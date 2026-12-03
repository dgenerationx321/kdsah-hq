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
import { openProjectSocket, type ProjectSocket, type SocketStatus } from "./socket.js";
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
  /** "missing": this tab has no valid token; the page tells the user to run `npx kdsah-hq`. */
  auth: "checking" | "ready" | "missing";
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
  /** Finds the token, then loads the project list. */
  boot(): Promise<void>;
  /** Snapshot, then live deltas over the WebSocket, until `closeProject`. */
  openProject(projectId: string): Promise<void>;
  closeProject(projectId: string): void;
  socket(projectId: string): ProjectSocket | undefined;
  api(): Api | undefined;
}

/**
 * The page's data (ADR 0048): one store, one projection view per open project, fed by the snapshot once
 * and the WebSocket after; a divergence (a gap or an event the projections refuse) takes a new snapshot.
 */
export const createHq = (deps: { fetchToken?: () => Promise<string | undefined> } = {}): Hq => {
  const store = createStore<HqState>(() => ({ auth: "checking", projects: [], connections: {} }));
  let api: Api | undefined;
  const views = new Map<string, ProjectionView<UiProjections>>();
  const sockets = new Map<string, ProjectSocket>();

  const setConnection = (id: string, patch: Partial<ProjectConnection>): void => {
    store.setState((s) => ({
      connections: {
        ...s.connections,
        [id]: { lastEventId: 0, status: "loading", ...s.connections[id], ...patch },
      },
    }));
  };

  const unauthorized = (): void => {
    forgetToken();
    for (const socket of sockets.values()) socket.close();
    sockets.clear();
    store.setState({ auth: "missing" });
  };

  const fail = (id: string, error: unknown): void => {
    if (error instanceof ApiError && error.status === 401) {
      unauthorized();
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    const fix = error instanceof ApiError ? error.fix : undefined;
    setConnection(id, {
      status: "error",
      error: { message, ...(fix === undefined ? {} : { fix }) },
    });
  };

  const loadSnapshot = async (id: string): Promise<void> => {
    if (api === undefined) return;
    const snapshot = await api.snapshot(id);
    const view = createProjectionView(UI_PROJECTIONS, {
      lastEventId: snapshot.lastEventId,
      state: seedFromSnapshot(snapshot),
    });
    views.set(id, view);
    const { project, sessions, allowlists, networkConfigError } = snapshot;
    setConnection(id, {
      state: view.all(),
      meta: { project, sessions, allowlists, networkConfigError },
      lastEventId: view.lastEventId,
    });
    sockets.get(id)?.resumeFrom(view.lastEventId);
  };

  const onEvents = (id: string, events: ClientEvent[]): void => {
    const view = views.get(id);
    if (view === undefined) return;
    probe(events);
    // Client events lack only the token hash, which no projection the page keeps needs.
    const result = view.apply(events as unknown as StoredEvent[]);
    if ("diverged" in result) {
      void loadSnapshot(id).catch((error: unknown) => {
        fail(id, error);
      });
      return;
    }
    if (result.changed.length > 0)
      setConnection(id, { state: view.all(), lastEventId: view.lastEventId });
    else setConnection(id, { lastEventId: view.lastEventId });
  };

  return {
    store,
    api: () => api,
    socket: (id) => sockets.get(id),

    async boot() {
      let token = takeToken();
      if (token === undefined) {
        const shared = shareToken(undefined);
        token = await (deps.fetchToken?.() ?? shared.token);
        if (token === undefined) {
          shared.close();
          store.setState({ auth: "missing" });
          return;
        }
      } else {
        // This tab answers other HQ tabs that open without a token.
        shareToken(token);
      }
      api = createApi(token, unauthorized);
      try {
        const [projects, limits] = await Promise.all([api.projects(), api.limits()]);
        store.setState({ auth: "ready", projects, limits });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) unauthorized();
        else throw error;
      }
    },

    async openProject(id) {
      if (api === undefined || sockets.has(id)) return;
      setConnection(id, { status: "loading" });
      try {
        await loadSnapshot(id);
      } catch (error) {
        fail(id, error);
        return;
      }
      const token = takeToken();
      if (token === undefined) {
        unauthorized();
        return;
      }
      sockets.set(
        id,
        openProjectSocket({
          projectId: id,
          token,
          lastEventId: () => views.get(id)?.lastEventId ?? 0,
          handlers: {
            onEvents: (_from, events) => {
              onEvents(id, events);
            },
            onLimits: (limits) => {
              store.setState({ limits });
            },
            onTerminal: () => undefined,
            onStatus: (status) => {
              setConnection(id, { status });
            },
          },
        }),
      );
    },

    closeProject(id) {
      sockets.get(id)?.close();
      sockets.delete(id);
      views.delete(id);
    },
  };
};
