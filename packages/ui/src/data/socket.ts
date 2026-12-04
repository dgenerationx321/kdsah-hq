import type { ClientEvent, LimitsView, WsServerMessage } from "@kdsah-hq/shared";

/** Reconnect delay after `attempt` failures: 0.5 s doubling to 10 s, with up to 25 % jitter. */
export const reconnectDelay = (attempt: number, random: () => number = Math.random): number => {
  const base = Math.min(10_000, 500 * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.75 + random() * 0.25));
};

export type SocketStatus = "connecting" | "open" | "reconnecting" | "closed" | "unauthorized";

export interface ProjectSocketHandlers {
  /** Events after the last one applied, in order (token hashes already removed by the daemon). */
  onEvents(from: number, events: ClientEvent[]): void;
  onLimits(limits: LimitsView): void;
  /** `history`: the terminal's whole history (sent first after each `sub-term`). */
  onTerminal(agentId: string, data: string, history: boolean): void;
  onStatus(status: SocketStatus): void;
  /** A connection closed before it ever opened (the upgrade was refused, or the daemon is down). */
  onRefused?(): void;
}

export interface ProjectSocket {
  /** Ask for events after `eventId` (after a fresh snapshot). */
  resumeFrom(eventId: number): void;
  subscribeTerminal(agentId: string): void;
  unsubscribeTerminal(agentId: string): void;
  close(): void;
}

/** Close codes the daemon uses: policy (bad message), try again (too far behind, 1013). */
const CLOSE_TRY_AGAIN = 1013;

export interface SocketInput {
  projectId: string;
  token: string;
  /** The id the page's view has applied up to; read again at every (re)connect. */
  lastEventId: () => number;
  handlers: ProjectSocketHandlers;
  url?: string;
  /** Tests. */
  WebSocketImpl?: typeof WebSocket;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export type SocketOpener = (input: SocketInput) => ProjectSocket;

/**
 * One project's WebSocket (§2.3, ADR 0005): the token as a subprotocol, `resume-from` the last event the
 * page applied, reconnect with backoff (at once after "too far behind"). Terminal subscriptions are
 * restored after a reconnect.
 */
export const openProjectSocket: SocketOpener = (input) => {
  const Ws = input.WebSocketImpl ?? WebSocket;
  const setTimer = input.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    input.clearTimer ??
    ((h) => {
      clearTimeout(h as ReturnType<typeof setTimeout>);
    });
  const url =
    input.url ??
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?project=${encodeURIComponent(input.projectId)}`;
  const terminals = new Set<string>();
  let socket: WebSocket | undefined;
  let attempt = 0;
  let timer: unknown;
  let closed = false;

  const send = (message: unknown): void => {
    if (socket?.readyState === Ws.OPEN) socket.send(JSON.stringify(message));
  };

  const connect = (): void => {
    input.handlers.onStatus(attempt === 0 ? "connecting" : "reconnecting");
    const ws = new Ws(url, ["kdsah-hq.v1", `bearer.${input.token}`]);
    socket = ws;
    let opened = false;
    ws.onopen = () => {
      if (closed || socket !== ws) return;
      opened = true;
      attempt = 0;
      input.handlers.onStatus("open");
      send({ t: "resume-from", eventId: input.lastEventId() });
      for (const agentId of terminals) send({ t: "sub-term", agentId });
    };
    ws.onmessage = (message: MessageEvent<unknown>) => {
      if (typeof message.data !== "string") return;
      let parsed: WsServerMessage;
      try {
        parsed = JSON.parse(message.data) as WsServerMessage;
      } catch {
        return;
      }
      if (parsed.t === "events") input.handlers.onEvents(parsed.from, parsed.events);
      else if (parsed.t === "limits")
        input.handlers.onLimits({ machine: parsed.machine, accounts: parsed.accounts });
      else input.handlers.onTerminal(parsed.agentId, parsed.data, parsed.history === true);
    };
    ws.onclose = (event: CloseEvent) => {
      if (socket !== ws || closed) return;
      socket = undefined;
      if (!opened) input.handlers.onRefused?.();
      // The upgrade was refused before opening: most likely the token (the daemon restarted). The page
      // checks with the API, which tells a 401 apart from the daemon being down.
      const delay = event.code === CLOSE_TRY_AGAIN ? 0 : reconnectDelay(attempt);
      attempt += 1;
      input.handlers.onStatus("reconnecting");
      timer = setTimer(connect, delay);
    };
  };

  connect();
  return {
    resumeFrom: (eventId) => {
      send({ t: "resume-from", eventId });
    },
    subscribeTerminal: (agentId) => {
      terminals.add(agentId);
      send({ t: "sub-term", agentId });
    },
    unsubscribeTerminal: (agentId) => {
      terminals.delete(agentId);
      send({ t: "unsub-term", agentId });
    },
    close: () => {
      closed = true;
      clearTimer(timer);
      socket?.close();
      socket = undefined;
      input.handlers.onStatus("closed");
    },
  };
};
