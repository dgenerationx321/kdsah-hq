import { createStore, type StoreApi } from "zustand/vanilla";
import {
  createProjectionView,
  UI_PROJECTIONS,
  type ProjectionView,
  type UiProjections,
  type ViewState,
} from "@kdsah-hq/core";
import type {
  ClientEvent,
  LimitsView,
  ProjectListItem,
  ProjectSnapshot,
  StoredEvent,
} from "@kdsah-hq/shared";
import { ApiError, createApi, type Api } from "./api.js";
import {
  openProjectSocket,
  type ProjectSocket,
  type SocketOpener,
  type SocketStatus,
} from "./socket.js";
import { forgetToken, shareToken, takeToken } from "./token.js";

/** The snapshot's own fields that are not projections (where agents run, network). */
export type ProjectMeta = Pick<
  ProjectSnapshot,
  "project" | "sessions" | "allowlists" | "networkConfigError"
>;

export interface ProjectConnection {
  status: "loading" | SocketStatus | "error";
  /** Every projection, as the daemon has them (ADR 0048). */
  state?: ViewState<UiProjections>;
  meta?: ProjectMeta;
  lastEventId: number;
  error?: { message: string; fix?: string };
}

export interface HqState {
  /**
   * "missing": this tab has no valid token (the page tells the user to run `npx kdsah-hq`);
   * "unreachable": the daemon did not answer.
   */
  auth: "checking" | "ready" | "missing" | "unreachable";
  projects: ProjectListItem[];
  limits?: LimitsView;
  connections: Record<string, ProjectConnection>;
}

/** The projection states a snapshot carries, keyed like the projections (singletons under `current`). */
export const seedFromSnapshot = (
  s: ProjectSnapshot,
): Partial<Record<keyof UiProjections, Readonly<Record<string, object>>>> => {
  const one = (row: object | null): Readonly<Record<string, object>> =>
    row === null ? {} : { current: row };
  return {
    tasks: s.tasks,
    agents: s.agents,
    pullRequests: s.pullRequests,
    actions: s.actions,
    messages: s.messages,
    accessRequests: s.accessRequests,
    grants: s.grants,
    networkBlocked: s.networkBlocked,
    stackDomains: s.stackDomains,
    milestones: s.milestones,
    milestoneReviews: s.milestoneReviews,
    spec: one(s.spec),
    teamProposals: s.teamProposals,
    approvedTeam: one(s.approvedTeam),
    draftMilestones: s.draftMilestones,
    draftTasks: s.draftTasks,
    planChanges: s.planChanges,
    priorities: s.priorities,
    gateRuns: s.gateRuns,
    costs: s.costs,
    signins: s.signins,
    watchdog: s.watchdog,
    settings: one(s.settings),
    projectStatus: one(s.projectStatus),
  };
};

/** Event → UI latency samples (ms) in dev builds, for the §1.16 budget (< 100 ms). */
const latency: number[] = [];
const probe = (events: readonly ClientEvent[]): void => {
  if (!import.meta.env.DEV) return;
  const now = Date.now();
  for (const event of events) latency.push(now - Date.parse(event.at));
  if (latency.length > 500) latency.splice(0, latency.length - 500);
};
/** p50 / p95 of the latency samples (dev builds; read from the console or a test). */
export const latencyStats = (): { p50: number; p95: number; n: number } => {
  const sorted = [...latency].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return { p50: at(0.5), p95: at(0.95), n: sorted.length };
};

export interface Hq {
  store: StoreApi<HqState>;
  /** Finds the token, then loads the project list (once; later calls share the first). */
  boot(): Promise<void>;
  /** Snapshot, then live deltas over the WebSocket, until `closeProject`. */
  openProject(projectId: string): Promise<void>;
  closeProject(projectId: string): void;
  /**
   * Keeps a project open while held (ADR 0049): opened on the first hold, closed `HOLD_GRACE_MS` after
   * the last release, so moving from the Lobby into the project (one screen releases, the next holds)
   * reuses the open stream instead of taking a new snapshot.
   */
  hold(projectId: string): () => void;
  /** Reloads the project list (window focus, after a pause or resume). */
  refreshProjects(): Promise<void>;
  socket(projectId: string): ProjectSocket | undefined;
  /**
   * Follows an agent's terminal (ADR 0012): the first listener subscribes (`sub-term`), the last one
   * unsubscribes; a later listener follows again so it gets the history too. Each history frame tells
   * the listeners to clear first (`{ reset: true }`), so a reconnect, a resync or a stale chunk never
   * doubles the output.
   */
  terminal(projectId: string, agentId: string, listener: TerminalListener): () => void;
  api(): Api | undefined;
}

/** What a terminal listener receives: output to append, or "clear" before the history comes again. */
export type TerminalListener = (chunk: { data: string } | { reset: true }) => void;

/** How long a released project stays open, in case the next screen holds it again (ADR 0049). */
export const HOLD_GRACE_MS = 5_000;

/** One open project: its view and socket; a close or a reopen replaces the session object. */
interface Session {
  view?: ProjectionView<UiProjections>;
  socket?: ProjectSocket;
  /** A new snapshot is loading: events are ignored until a fresh socket replays from it. */
  resyncing: boolean;
  /** Its snapshot failed: the next open (a screen holding it again, or Retry) starts afresh. */
  failed?: boolean;
}

/**
 * The page's data (ADR 0048): one store, one projection view per open project, fed by the snapshot once
 * and the WebSocket after. A divergence (a gap or an event the projections refuse) takes one new
 * snapshot and then a fresh socket, which replays everything after it (the daemon never resends events on
 * a connection that already sent them).
 */
export const createHq = (
  deps: {
    fetchToken?: () => Promise<string | undefined>;
    /** Tests: the API and the socket opener. */
    api?: (token: string, onUnauthorized: () => void) => Api;
    openSocket?: SocketOpener;
    token?: () => string | undefined;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
  } = {},
): Hq => {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    });
  const holds = new Map<string, { count: number; timer?: unknown }>();
  const store = createStore<HqState>(() => ({ auth: "checking", projects: [], connections: {} }));
  let api: Api | undefined;
  let token: string | undefined;
  let booting: Promise<void> | undefined;
  let closeShare: (() => void) | undefined;
  const sessions = new Map<string, Session>();
  /** Terminal listeners by project, then agent. */
  const terminalListeners = new Map<string, Map<string, Set<TerminalListener>>>();
  const open = deps.openSocket ?? openProjectSocket;

  const setConnection = (id: string, patch: Partial<ProjectConnection>): void => {
    if (!sessions.has(id)) return;
    store.setState((s) => ({
      connections: {
        ...s.connections,
        [id]: { lastEventId: 0, status: "loading", ...s.connections[id], ...patch },
      },
    }));
  };

  const unauthorized = (): void => {
    forgetToken();
    // This tab stops handing the old token to other tabs.
    closeShare?.();
    closeShare = undefined;
    token = undefined;
    for (const session of sessions.values()) session.socket?.close();
    sessions.clear();
    store.setState({ auth: "missing", connections: {} });
  };

  const fail = (id: string, session: Session, error: unknown): void => {
    if (error instanceof ApiError && error.status === 401) {
      unauthorized();
      return;
    }
    // A failure of a session that was closed or replaced since says nothing about the current one.
    if (sessions.get(id) !== session) return;
    session.failed = true;
    session.socket?.close();
    delete session.socket;
    const message = error instanceof Error ? error.message : String(error);
    const fix = error instanceof ApiError ? error.fix : undefined;
    setConnection(id, {
      status: "error",
      error: { message, ...(fix === undefined ? {} : { fix }) },
    });
  };

  const live = (id: string, session: Session): boolean => sessions.get(id) === session;

  /** Loads a snapshot into a new view; false when the project was closed or reopened meanwhile. */
  const loadSnapshot = async (id: string, session: Session): Promise<boolean> => {
    if (api === undefined) return false;
    const snapshot = await api.snapshot(id);
    if (!live(id, session)) return false;
    const view = createProjectionView(UI_PROJECTIONS, {
      lastEventId: snapshot.lastEventId,
      state: seedFromSnapshot(snapshot),
    });
    session.view = view;
    const { project, sessions: hosts, allowlists, networkConfigError } = snapshot;
    setConnection(id, {
      state: view.all(),
      meta: { project, sessions: hosts, allowlists, networkConfigError },
      lastEventId: view.lastEventId,
    });
    return true;
  };

  /** A refused WebSocket upgrade does not say why: a cheap API call tells a revoked token apart. */
  const checkToken = (): void => {
    void api?.limits().catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) unauthorized();
    });
  };

  const onEvents = (id: string, session: Session, events: ClientEvent[]): void => {
    const view = session.view;
    if (view === undefined || session.resyncing || !live(id, session)) return;
    probe(events);
    // Client events lack only the token hash, which no projection the page keeps needs.
    const result = view.apply(events as unknown as StoredEvent[]);
    if ("diverged" in result) {
      void resync(id, session);
      return;
    }
    setConnection(
      id,
      result.changed.length > 0
        ? { state: view.all(), lastEventId: view.lastEventId }
        : { lastEventId: view.lastEventId },
    );
  };

  const openSocket = (id: string, session: Session): void => {
    if (token === undefined) {
      unauthorized();
      return;
    }
    session.socket = open({
      projectId: id,
      token,
      lastEventId: () => session.view?.lastEventId ?? 0,
      handlers: {
        onEvents: (_from, events) => {
          onEvents(id, session, events);
        },
        onLimits: (limits) => {
          store.setState({ limits });
        },
        onTerminal: (agentId, data, history) => {
          if (!live(id, session)) return;
          for (const listener of terminalListeners.get(id)?.get(agentId) ?? []) {
            // A history replaces whatever the view shows (a reconnect, a resync, a late joiner, or a
            // chunk from an earlier subscription that arrived first).
            if (history) listener({ reset: true });
            listener({ data });
          }
        },
        onStatus: (status) => {
          if (live(id, session)) setConnection(id, { status });
        },
        onRefused: checkToken,
      },
    });
    // A fresh socket (a resync) follows the terminals this page still shows.
    for (const agentId of terminalListeners.get(id)?.keys() ?? []) {
      session.socket.subscribeTerminal(agentId);
    }
  };

  /** One new snapshot at a time, then a fresh socket that replays from it. */
  async function resync(id: string, session: Session): Promise<void> {
    if (session.resyncing) return;
    session.resyncing = true;
    session.socket?.close();
    delete session.socket;
    setConnection(id, { status: "loading" });
    try {
      if (!(await loadSnapshot(id, session))) return;
      session.resyncing = false;
      openSocket(id, session);
    } catch (error) {
      session.resyncing = false;
      fail(id, session, error);
    }
  }

  const bootNow = async (): Promise<void> => {
    let found = deps.token?.() ?? takeToken();
    if (found === undefined) {
      const asked = shareToken(undefined);
      found = await (deps.fetchToken?.() ?? asked.token);
      if (found === undefined) {
        asked.close();
        store.setState({ auth: "missing" });
        return;
      }
      closeShare = asked.close;
    } else {
      // This tab answers other HQ tabs that open without a token.
      closeShare = shareToken(found).close;
    }
    token = found;
    api = (deps.api ?? createApi)(found, unauthorized);
    try {
      const [projects, limits] = await Promise.all([api.projects(), api.limits()]);
      store.setState({ auth: "ready", projects, limits });
      // Screens may hold projects before the token is known: open them now.
      for (const [id, held] of holds) if (held.count > 0) void openProject(id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) unauthorized();
      else store.setState({ auth: "unreachable" });
    }
  };

  const openProject = async (id: string): Promise<void> => {
    if (api === undefined) return;
    const existing = sessions.get(id);
    if (existing !== undefined && existing.failed !== true) return;
    existing?.socket?.close();
    const session: Session = { resyncing: false };
    sessions.set(id, session);
    // A fresh start: the last failure's message goes.
    store.setState((s) => ({
      connections: { ...s.connections, [id]: { status: "loading", lastEventId: 0 } },
    }));
    try {
      if (!(await loadSnapshot(id, session))) return;
    } catch (error) {
      fail(id, session, error);
      return;
    }
    if (live(id, session)) openSocket(id, session);
  };

  const closeProject = (id: string): void => {
    const session = sessions.get(id);
    sessions.delete(id);
    session?.socket?.close();
    store.setState((s) => {
      const rest = { ...s.connections };
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a fresh copy, keyed by project id
      delete rest[id];
      return { connections: rest };
    });
  };

  return {
    store,
    api: () => api,
    socket: (id) => sessions.get(id)?.socket,

    terminal(id, agentId, listener) {
      const byAgent = terminalListeners.get(id) ?? new Map<string, Set<TerminalListener>>();
      terminalListeners.set(id, byAgent);
      const listeners = byAgent.get(agentId) ?? new Set<TerminalListener>();
      byAgent.set(agentId, listeners);
      listeners.add(listener);
      const socket = sessions.get(id)?.socket;
      // A later listener needs the history too: follow again, and every view gets a fresh one.
      if (listeners.size > 1) socket?.unsubscribeTerminal(agentId);
      socket?.subscribeTerminal(agentId);
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        listeners.delete(listener);
        if (listeners.size > 0) return;
        byAgent.delete(agentId);
        if (byAgent.size === 0) terminalListeners.delete(id);
        sessions.get(id)?.socket?.unsubscribeTerminal(agentId);
      };
    },

    boot() {
      booting ??= bootNow();
      return booting;
    },

    openProject,

    closeProject(id) {
      const held = holds.get(id);
      if (held !== undefined) clearTimer(held.timer);
      holds.delete(id);
      closeProject(id);
    },

    hold(id) {
      const held = holds.get(id) ?? { count: 0 };
      holds.set(id, held);
      clearTimer(held.timer);
      delete held.timer;
      held.count += 1;
      if (held.count === 1) void openProject(id);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held.count -= 1;
        if (held.count > 0) return;
        held.timer = setTimer(() => {
          if (holds.get(id) !== held || held.count > 0) return;
          holds.delete(id);
          closeProject(id);
        }, HOLD_GRACE_MS);
      };
    },

    async refreshProjects() {
      if (api === undefined) return;
      try {
        store.setState({ projects: await api.projects() });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) unauthorized();
        // Otherwise the list stays as it was; the next focus tries again.
      }
    },
  };
};
