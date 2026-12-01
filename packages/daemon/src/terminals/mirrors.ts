import headless from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import type { Logger, SessionHost } from "@kdsah-hq/shared";

const { Terminal } = headless;

/** The mirror's size matches the sessions' (200×50); 1 000 lines of scrollback per agent. */
const COLS = 200;
const ROWS = 50;
const SCROLLBACK = 1_000;
/** How much of a session's log seeds a mirror after a daemon restart. */
const SEED_BYTES = 256 * 1024;

interface Mirror {
  host: SessionHost;
  term: InstanceType<typeof Terminal>;
  serializer: SerializeAddon;
  stopFeed: () => void;
  listeners: Set<(chunk: string) => void>;
  /** Resolves once the seed (recent output) has been written. */
  ready: Promise<void>;
  /** Chunks fed so far (to know when the buffer has caught up). */
  fed: () => number;
}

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
  const keyOf = (projectId: string, agentId: string): string => `${projectId}\u0000${agentId}`;

  const dispose = (key: string): void => {
    const mirror = mirrors.get(key);
    if (mirror === undefined) return;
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
    // Live output waits until the seed is in, so the buffer keeps the session's order.
    const queued: string[] = [];
    let seeded = false;
    let fed = 0;
    const stopFeed = host.onOutput(agentId, (chunk) => {
      fed += 1;
      if (seeded) term.write(chunk);
      else queued.push(chunk);
      for (const fn of listeners) fn(chunk);
    });
    const ready = host
      .recentOutput(agentId, SEED_BYTES)
      .catch((error: unknown) => {
        logger?.warn({ err: error, projectId, agentId }, "could not read terminal history");
        return "";
      })
      .then(async (seed) => {
        await write(term, seed + queued.join(""));
        queued.length = 0;
        seeded = true;
      });
    const mirror: Mirror = { host, term, serializer, stopFeed, listeners, ready, fed: () => fed };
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
      // Until no chunk arrived while waiting: then the buffer holds everything fed so far, and the
      // serialize + listen below run without a gap (no event can fire between them).
      for (let seen = -1; seen !== mirror.fed();) {
        seen = mirror.fed();
        await write(mirror.term, "");
      }
      const history = mirror.serializer.serialize({ scrollback: SCROLLBACK });
      mirror.listeners.add(fn);
      return {
        history,
        unsubscribe: () => {
          mirror.listeners.delete(fn);
        },
      };
    },

    closeProject(projectId) {
      for (const key of [...mirrors.keys()]) {
        if (key.startsWith(`${projectId}\u0000`)) dispose(key);
      }
    },

    closeAll() {
      for (const key of [...mirrors.keys()]) dispose(key);
    },
  };
};
