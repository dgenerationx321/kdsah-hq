import websocket from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import type { RawData, WebSocket } from "ws";
import {
  HqError,
  WsClientMessageSchema,
  type StoredEvent,
  type WsServerMessage,
} from "@kdsah-hq/shared";
import { WS_PROTOCOL } from "../http/auth.js";
import type { ProjectRegistry } from "../projects/registry.js";

export interface WsHubOptions {
  /** How long live events are gathered before one `events` message (§2.3: ~50 ms). */
  batchMs?: number;
  /** Close a socket whose unsent data exceeds this; the client reconnects with `resume-from`. */
  maxBufferedBytes?: number;
  /** Events buffered before the first `resume-from`; more means the client is not following. */
  maxPendingEvents?: number;
  /** Events per message when replaying a backlog. */
  pageSize?: number;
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
): Promise<void> => {
  const batchMs = options.batchMs ?? 50;
  const maxBuffered = options.maxBufferedBytes ?? 4 * 1024 * 1024;
  const maxPending = options.maxPendingEvents ?? 10_000;
  const pageSize = options.pageSize ?? 500;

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

      const sendEvents = (events: StoredEvent[]): void => {
        if (lastSentId === undefined) return;
        const fresh = events.filter((event) => event.id > (lastSentId ?? 0));
        if (fresh.length === 0) return;
        const from = lastSentId;
        if (send({ t: "events", from, events: fresh })) lastSentId = fresh.at(-1)?.id ?? from;
      };

      // While a replay runs, live events wait: sending one would move the cursor past events the
      // replay has not sent yet, and those would be lost.
      let replaying = false;
      let replays: Promise<void> = Promise.resolve();

      const flush = (): void => {
        timer = undefined;
        if (replaying) return;
        const batch = pending;
        pending = [];
        sendEvents(batch);
      };

      const unsubscribe = runtime.store.subscribe((event) => {
        pending.push(event);
        if (lastSentId === undefined && pending.length > maxPending) {
          socket.close(CLOSE_TRY_AGAIN, "Send resume-from after connecting");
          return;
        }
        if (lastSentId !== undefined && !replaying) timer ??= setTimeout(flush, batchMs);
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
        if (pending.length > 0) timer ??= setTimeout(flush, batchMs);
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
        // Terminal subscriptions (sub-term / unsub-term) are accepted; terminals arrive in Phase 1.
        if (parsed.data.t === "resume-from") {
          const from = parsed.data.eventId;
          replays = replays
            .then(() => replayFrom(from))
            .catch((error: unknown) => {
              request.log.error({ err: error }, "websocket replay failed");
              socket.close(1011, "Replay failed");
            });
        }
      });

      socket.on("close", () => {
        unsubscribe();
        if (timer !== undefined) clearTimeout(timer);
      });
    },
  );
};
