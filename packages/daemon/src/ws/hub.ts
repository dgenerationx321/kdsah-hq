import websocket from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import type { RawData, WebSocket } from "ws";
import {
  HqError,
  WsClientMessageSchema,
  type LimitsView,
  type StoredEvent,
  type WsServerMessage,
} from "@kdsah-hq/shared";
import { redactEvent } from "../agents/view.js";
import { WS_PROTOCOL } from "../http/auth.js";
import type { ProjectRegistry } from "../projects/registry.js";

/** A terminal subscription: the history first, then each new chunk (ADR 0012). */
export interface TerminalStreams {
  /** undefined: the project runs no agents (the subscription is ignored). */
  subscribe(
    projectId: string,
    agentId: string,
    fn: (chunk: string) => void,
  ): Promise<{ history: string; unsubscribe: () => void }> | undefined;
}

/** Terminals one socket may follow at once. */
const MAX_TERMINALS = 16;

export interface WsHubOptions {
  /** How long live events are gathered before one `events` message (§2.3: ~50 ms). */
  batchMs?: number;
  /** Close a socket whose unsent data exceeds this; the client reconnects with `resume-from`. */
  maxBufferedBytes?: number;
  /** Events buffered before the first `resume-from`; more means the client is not following. */
  maxPendingEvents?: number;
  /** Events per message when replaying a backlog. */
  pageSize?: number;
  /** How often machine usage is checked for the `limits` message (ms). */
  limitsMs?: number;
}

const CLOSE_POLICY = 1008;

/** A WebSocket frame as text, whatever buffer shape `ws` hands over. */
export const rawToText = (raw: RawData): string =>
  Buffer.isBuffer(raw)
    ? raw.toString("utf8")
    : Array.isArray(raw)
      ? Buffer.concat(raw).toString("utf8")
      : Buffer.from(raw).toString("utf8");
const CLOSE_TRY_AGAIN = 1013;

/**
 * `GET /ws?project=:id` (§2.3). The client first loads `/snapshot`, then sends
 * `{ t: "resume-from", eventId: snapshot.lastEventId }`; the server replays anything after that and
 * then streams live events. A per-connection cursor (`lastSentId`) guarantees every event is sent
 * exactly once and in order, even when replay and live events overlap.
 */
export const registerWsHub = async (
  app: FastifyInstance,
  registry: ProjectRegistry,
  options: WsHubOptions = {},
  terminals?: TerminalStreams,
  /** Agents running on this machine (ADR 0045): sent on connect and whenever it changes. */
  limits?: () => LimitsView,
): Promise<void> => {
  const batchMs = options.batchMs ?? 50;
  const maxBuffered = options.maxBufferedBytes ?? 4 * 1024 * 1024;
  const maxPending = options.maxPendingEvents ?? 10_000;
  const pageSize = options.pageSize ?? 500;

  // One check for every socket (the machine's usage is the same for all), every limitsMs.
  const limitSenders = new Set<(text: string, view: LimitsView) => void>();
  let limitsTimer: NodeJS.Timeout | undefined;
  /** Never throws: a project that cannot be read skips this round (logged), the daemon stays up. */
  const currentLimits = (): { text: string; view: LimitsView } | undefined => {
    if (limits === undefined) return undefined;
    try {
      const view = limits();
      return { text: JSON.stringify(view), view };
    } catch (error) {
      app.log.warn({ err: error }, "could not compute the machine's agent usage");
      return undefined;
    }
  };
  const startLimits = (): void => {
    if (limits === undefined || limitsTimer !== undefined) return;
    limitsTimer = setInterval(() => {
      if (limitSenders.size === 0) return;
      const now = currentLimits();
      if (now !== undefined) for (const sendTo of limitSenders) sendTo(now.text, now.view);
    }, options.limitsMs ?? 2000);
    limitsTimer.unref();
  };
  app.addHook("onClose", (_instance, done) => {
    if (limitsTimer !== undefined) clearInterval(limitsTimer);
    done();
  });

  // A refused upgrade (401/403/404…) is answered on the raw socket, which @fastify/websocket then
  // leaves open; Node keeps counting it, so the server could never finish closing. End it here.
  app.addHook("onResponse", (request, reply, done) => {
    if (request.headers.upgrade !== undefined && reply.statusCode !== 101) {
      request.raw.socket.destroy();
    }
    done();
  });

  await app.register(websocket, {
    options: {
      maxPayload: 64 * 1024,
      handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
    },
  });

  app.get<{ Querystring: { project?: string } }>(
    "/ws",
    {
      websocket: true,
      config: { auth: "ws" },
      preValidation: (request, _reply, done) => {
        const id = request.query.project;
        if (id === undefined) {
          done(new HqError("VALIDATION_FAILED", "The project query parameter is required"));
          return;
        }
        try {
          registry.get(id);
          done();
        } catch (error) {
          done(error instanceof Error ? error : new Error(String(error)));
        }
      },
    },
    (socket: WebSocket, request) => {
      const runtime = registry.runtime(request.query.project ?? "");
      let lastSentId: number | undefined;
      let pending: StoredEvent[] = [];
      let timer: NodeJS.Timeout | undefined;

      const send = (message: WsServerMessage): boolean => {
        if (socket.readyState !== socket.OPEN) return false;
        if (socket.bufferedAmount > maxBuffered) {
          socket.close(CLOSE_TRY_AGAIN, "Too far behind; reconnect with resume-from");
          return false;
        }
        socket.send(JSON.stringify(message));
        return true;
      };

      /**
       * When the last `events` message went out (the batch window starts there), on the monotonic clock:
       * a wall-clock jump never delays the stream.
       */
      let flushedAt = Number.NEGATIVE_INFINITY;
      const sendEvents = (events: StoredEvent[]): void => {
        if (lastSentId === undefined) return;
        const fresh = events.filter((event) => event.id > (lastSentId ?? 0));
        if (fresh.length === 0) return;
        const from = lastSentId;
        // Token hashes stay inside the daemon (ADR 0045), as in the snapshot.
        if (send({ t: "events", from, events: fresh.map(redactEvent) })) {
          lastSentId = fresh.at(-1)?.id ?? from;
          flushedAt = performance.now();
        }
      };

      // While a replay runs, live events wait: sending one would move the cursor past events the
      // replay has not sent yet, and those would be lost.
      let replaying = false;
      let replays: Promise<void> = Promise.resolve();

      /**
       * Sends what is pending at the window's end: right away (next tick, so events appended together
       * go together) when the last message is older than `batchMs`, else when its window closes. A
       * quiet stream's events show at once; a busy one still sends at most one message per ~batchMs
       * (§2.3).
       */
      const schedule = (): void => {
        const wait = Math.min(batchMs, Math.max(0, flushedAt + batchMs - performance.now()));
        timer ??= setTimeout(flush, wait);
      };

      const flush = (): void => {
        timer = undefined;
        if (replaying) return;
        const batch = pending;
        pending = [];
        sendEvents(batch);
      };

      /**
       * Followed terminals: output is gathered per agent and sent every ~batchMs, like events. Each
       * subscription has its own entry object; a late answer for an entry that was replaced (unsub
       * and sub again while it was pending) only unsubscribes itself.
       */
      interface Followed {
        stop?: () => void;
        buffer: string;
        timer?: NodeJS.Timeout | undefined;
      }
      const followed = new Map<string, Followed>();
      const flushTerm = (agentId: string, entry: Followed): void => {
        entry.timer = undefined;
        if (followed.get(agentId) !== entry || entry.buffer === "") return;
        const data = entry.buffer;
        entry.buffer = "";
        send({ t: "term", agentId, data });
      };
      const unfollow = (agentId: string): void => {
        const entry = followed.get(agentId);
        followed.delete(agentId);
        if (entry === undefined) return;
        entry.stop?.();
        if (entry.timer !== undefined) clearTimeout(entry.timer);
      };
      const follow = (agentId: string): void => {
        if (terminals === undefined || followed.has(agentId)) return;
        // Own properties only: "constructor" is a valid-looking id but no agent.
        if (!Object.hasOwn(runtime.engine.state("agents"), agentId)) return;
        if (followed.size >= MAX_TERMINALS) {
          socket.close(CLOSE_POLICY, `At most ${String(MAX_TERMINALS)} terminals at once`);
          return;
        }
        const entry: Followed = { buffer: "" };
        const pendingSub = terminals.subscribe(runtime.projectId, agentId, (chunk) => {
          if (followed.get(agentId) !== entry) return;
          entry.buffer += chunk;
          entry.timer ??= setTimeout(() => {
            flushTerm(agentId, entry);
          }, batchMs);
        });
        if (pendingSub === undefined) return;
        followed.set(agentId, entry);
        pendingSub
          .then(({ history, unsubscribe: stop }) => {
            // Unsubscribed (or replaced), or the socket closed, while the history was prepared.
            if (followed.get(agentId) !== entry || socket.readyState !== socket.OPEN) {
              stop();
              return;
            }
            entry.stop = stop;
            send({ t: "term", agentId, data: history, history: true });
          })
          .catch((error: unknown) => {
            if (followed.get(agentId) === entry) followed.delete(agentId);
            request.log.warn({ err: error, agentId }, "could not open the agent's terminal");
          });
      };

      // Machine usage: once now, then whenever the hub's check sees a change.
      let lastLimits: string | undefined;
      const sendLimits = (text: string, view: LimitsView): void => {
        if (text === lastLimits) return;
        lastLimits = text;
        send({ t: "limits", ...view });
      };
      if (limits !== undefined) {
        const first = currentLimits();
        if (first !== undefined) sendLimits(first.text, first.view);
        limitSenders.add(sendLimits);
        startLimits();
      }

      const unsubscribe = runtime.store.subscribe((event) => {
        pending.push(event);
        if (lastSentId === undefined && pending.length > maxPending) {
          socket.close(CLOSE_TRY_AGAIN, "Send resume-from after connecting");
          return;
        }
        if (lastSentId !== undefined && !replaying) schedule();
      });

      /**
       * Replays the backlog after `eventId`, never before what this socket already received (a
       * repeated resume-from cannot duplicate events). Stops as soon as the socket closes and gives
       * the event loop a turn between pages, so a large history cannot stall the daemon.
       */
      const replayFrom = async (eventId: number): Promise<void> => {
        replaying = true;
        try {
          lastSentId = Math.max(lastSentId ?? eventId, eventId);
          let page: StoredEvent[] = [];
          for (const event of runtime.store.since(lastSentId)) {
            if (socket.readyState !== socket.OPEN) return;
            page.push(event);
            if (page.length === pageSize) {
              sendEvents(page);
              page = [];
              await new Promise<void>((resume) => setImmediate(resume));
            }
          }
          sendEvents(page);
        } finally {
          replaying = false;
        }
        pending = pending.filter((event) => event.id > (lastSentId ?? 0));
        if (pending.length > 0) schedule();
      };

      socket.on("message", (raw) => {
        let message: unknown;
        try {
          message = JSON.parse(rawToText(raw));
        } catch {
          socket.close(CLOSE_POLICY, "Messages must be JSON");
          return;
        }
        const parsed = WsClientMessageSchema.safeParse(message);
        if (!parsed.success) {
          socket.close(CLOSE_POLICY, "Unknown message");
          return;
        }
        if (parsed.data.t === "sub-term") {
          follow(parsed.data.agentId);
          return;
        }
        if (parsed.data.t === "unsub-term") {
          unfollow(parsed.data.agentId);
          return;
        }
        // resume-from
        const from = parsed.data.eventId;
        replays = replays
          .then(() => replayFrom(from))
          .catch((error: unknown) => {
            request.log.error({ err: error }, "websocket replay failed");
            socket.close(1011, "Replay failed");
          });
      });

      socket.on("close", () => {
        limitSenders.delete(sendLimits);
        for (const agentId of [...followed.keys()]) unfollow(agentId);
        unsubscribe();
        if (timer !== undefined) clearTimeout(timer);
      });
    },
  );
};
