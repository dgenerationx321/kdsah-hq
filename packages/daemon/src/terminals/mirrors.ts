import headless from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { TERMINAL_SIZE, type Logger, type SessionHost } from "@kdsah-hq/shared";

const { Terminal } = headless;

/** The mirror's size matches the sessions' (200×50); 1 000 lines of scrollback per agent. */
const COLS = TERMINAL_SIZE.cols;
const ROWS = TERMINAL_SIZE.rows;
const SCROLLBACK = 1_000;
/** How much of a session's log seeds a mirror after a daemon restart. */
const SEED_BYTES = 256 * 1024;

interface Mirror {
  agentId: string;
  /** Set on dispose: late output or a late seed must not touch a disposed terminal. */
  state: { disposed: boolean };
  host: SessionHost;
  term: InstanceType<typeof Terminal>;
  serializer: SerializeAddon;
  stopFeed: () => void;
  listeners: Set<(chunk: string) => void>;
  /** Resolves once the seed (recent output) has been written. */
  ready: Promise<void>;
}

/** How often mirrors of ended sessions nobody watches are dropped. */
const SWEEP_MS = 60_000;

export interface TerminalSubscription {
  /** The terminal as it looks now (escape codes that redraw it), with its scrollback. */
  history: string;
  unsubscribe(): void;
}

/**
 * Server-side `@xterm/headless` buffers, one per agent (§1.16, ADR 0012): fed from the session's
 * output from the moment it starts (or seeded from its recent log after a daemon restart), so a
 * reopened terminal drawer shows its history at once.
 */
export interface TerminalMirrors {
  /** Starts mirroring an agent's session (idempotent; a different host replaces the mirror). */
  attach(projectId: string, agentId: string, host: SessionHost): void;
  /** Current history plus every later chunk, until unsubscribed. */
  subscribe(
    projectId: string,
    agentId: string,
    host: SessionHost,
    fn: (chunk: string) => void,
  ): Promise<TerminalSubscription>;
  /** Drops every mirror of a project (closing it, or the daemon stopping). */
  closeProject(projectId: string): void;
  closeAll(): void;
}

const write = (term: InstanceType<typeof Terminal>, data: string): Promise<void> =>
  new Promise((resolve) => {
    term.write(data, resolve);
  });

export const createTerminalMirrors = (logger?: Logger): TerminalMirrors => {
  const mirrors = new Map<string, Mirror>();
  /** Drops a mirror nobody watches once its session has ended (it would only hold memory). */
  const dropIfIdle = (key: string, mirror: Mirror): void => {
    if (mirror.listeners.size > 0) return;
    void mirror.host
      .isAlive(mirror.agentId)
      .then((alive) => {
        if (!alive && mirror.listeners.size === 0 && mirrors.get(key) === mirror) dispose(key);
      })
      .catch(() => undefined);
  };
  const sweeper = setInterval(() => {
    for (const [key, mirror] of mirrors) dropIfIdle(key, mirror);
  }, SWEEP_MS);
  sweeper.unref();
  const keyOf = (projectId: string, agentId: string): string => `${projectId}\u0000${agentId}`;

  const dispose = (key: string): void => {
    const mirror = mirrors.get(key);
    if (mirror === undefined) return;
    mirror.state.disposed = true;
    mirror.stopFeed();
    mirror.term.dispose();
    mirrors.delete(key);
  };

  const attach = (projectId: string, agentId: string, host: SessionHost): Mirror => {
    const key = keyOf(projectId, agentId);
    const existing = mirrors.get(key);
    if (existing?.host === host) return existing;
    dispose(key);
    const term = new Terminal({
      cols: COLS,
      rows: ROWS,
      scrollback: SCROLLBACK,
      allowProposedApi: true,
    });
    const serializer = new SerializeAddon();
    term.loadAddon(serializer);
    const listeners = new Set<(chunk: string) => void>();
    // Live output waits until the seed is in, so the buffer keeps the session's order. Listeners get
    // each chunk from its write callback — once it is in the buffer — so a subscriber's history
    // (taken in a write callback too) and its live chunks never overlap or leave a gap.
    const queued: string[] = [];
    let seeded = false;
    const state = { disposed: false };
    const stopFeed = host.onOutput(agentId, (chunk) => {
      if (state.disposed) return;
      if (!seeded) {
        queued.push(chunk);
        return;
      }
      term.write(chunk, () => {
        for (const fn of listeners) fn(chunk);
      });
    });
    const ready = host
      .recentOutput(agentId, SEED_BYTES)
      .catch((error: unknown) => {
        logger?.warn({ err: error, projectId, agentId }, "could not read terminal history");
        return "";
      })
      .then((seed) => {
        if (state.disposed) return;
        // Synchronously: no chunk can slip in between taking the queue and writing it.
        const data = seed + queued.join("");
        queued.length = 0;
        seeded = true;
        return write(term, data);
      });
    const mirror: Mirror = { agentId, state, host, term, serializer, stopFeed, listeners, ready };
    mirrors.set(key, mirror);
    return mirror;
  };

  return {
    attach: (projectId, agentId, host) => {
      attach(projectId, agentId, host);
    },

    async subscribe(projectId, agentId, host, fn) {
      const mirror = attach(projectId, agentId, host);
      await mirror.ready;
      // In the callback of an empty write, the buffer holds exactly the chunks written before it, and
      // every later chunk's callback runs after the listener is added.
      const history = await new Promise<string>((resolve) => {
        mirror.term.write("", () => {
          mirror.listeners.add(fn);
          resolve(mirror.serializer.serialize({ scrollback: SCROLLBACK }));
        });
      });
      const key = keyOf(projectId, agentId);
      return {
        history,
        unsubscribe: () => {
          mirror.listeners.delete(fn);
          dropIfIdle(key, mirror);
        },
      };
    },

    closeProject(projectId) {
      for (const key of [...mirrors.keys()]) {
        if (key.startsWith(`${projectId}\u0000`)) dispose(key);
      }
    },

    closeAll() {
      clearInterval(sweeper);
      for (const key of [...mirrors.keys()]) dispose(key);
    },
  };
};
