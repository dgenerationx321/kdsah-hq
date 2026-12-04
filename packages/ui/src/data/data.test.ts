import { describe, expect, it } from "vitest";
import { UI_PROJECTIONS } from "@kdsah-hq/core";
import type { ProjectSnapshot } from "@kdsah-hq/shared";
import { openProjectSocket, reconnectDelay, type SocketStatus } from "./socket.js";
import { seedFromSnapshot } from "./store.js";
import { forgetToken, takeToken } from "./token.js";

/** The browser's data layer (ADR 0048), without a browser: fakes for location, history and sockets. */

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";

const fakeLocation = (hash: string) =>
  ({ hash, pathname: "/p/shop-7f3a2c", search: "?x=1" }) as unknown as Location;
const fakeHistory = () => {
  const calls: string[] = [];
  return {
    calls,
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, url: string) => calls.push(url),
    } as unknown as History,
  };
};

describe("token", () => {
  it("takes the token from the fragment and removes it from the address bar at once", () => {
    forgetToken();
    const h = fakeHistory();
    expect(takeToken(fakeLocation(`#t=${TOKEN}`), h.history)).toBe(TOKEN);
    expect(h.calls).toEqual(["/p/shop-7f3a2c?x=1"]);
    // Kept for this tab (in memory where storage is missing).
    expect(takeToken(fakeLocation(""), fakeHistory().history)).toBe(TOKEN);
    forgetToken();
    expect(takeToken(fakeLocation(""), fakeHistory().history)).toBeUndefined();
  });

  it("removes a malformed token from the address bar without keeping it", () => {
    forgetToken();
    const h = fakeHistory();
    expect(takeToken(fakeLocation("#t=<script>"), h.history)).toBeUndefined();
    expect(h.calls).toHaveLength(1);
  });
});

describe("reconnect backoff", () => {
  it("starts at about half a second, doubles, and stops at ten seconds", () => {
    const top = () => 1;
    expect([0, 1, 2, 3, 4, 5, 10].map((n) => reconnectDelay(n, top))).toEqual([
      500, 1000, 2000, 4000, 8000, 10_000, 10_000,
    ]);
    // Jitter only shortens it, by up to a quarter.
    expect(reconnectDelay(2, () => 0)).toBe(1500);
  });
});

/** A WebSocket stand-in the test drives. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

describe("project socket", () => {
  it("sends the token as a subprotocol, resumes from the last applied event, and reconnects", () => {
    FakeSocket.all = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const statuses: SocketStatus[] = [];
    const received: number[] = [];
    let applied = 7;
    const socket = openProjectSocket({
      projectId: "shop-7f3a2c",
      token: TOKEN,
      url: "ws://localhost:7420/ws?project=shop-7f3a2c",
      lastEventId: () => applied,
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      setTimer: (fn, ms) => timers.push({ fn, ms }),
      clearTimer: () => undefined,
      handlers: {
        onEvents: (_from, events) => {
          for (const e of events) received.push(e.id);
        },
        onLimits: () => undefined,
        onTerminal: () => undefined,
        onStatus: (s) => statuses.push(s),
      },
    });
    const first = FakeSocket.all[0];
    expect(first?.protocols).toEqual(["kdsah-hq.v1", `bearer.${TOKEN}`]);
    socket.subscribeTerminal("meera");
    first?.open();
    expect(first?.sent).toEqual([
      { t: "resume-from", eventId: 7 },
      { t: "sub-term", agentId: "meera" },
    ]);
    first?.onmessage?.({
      data: JSON.stringify({ t: "events", from: 7, events: [{ id: 8 }, { id: 9 }] }),
    });
    expect(received).toEqual([8, 9]);
    applied = 9;
    // Dropped: a reconnect after the backoff, resuming from what was applied, terminal restored.
    first?.drop();
    expect(timers.at(-1)?.ms).toBeGreaterThan(0);
    timers.at(-1)?.fn();
    const second = FakeSocket.all[1];
    second?.open();
    expect(second?.sent).toEqual([
      { t: "resume-from", eventId: 9 },
      { t: "sub-term", agentId: "meera" },
    ]);
    // "Too far behind" (1013): reconnect at once.
    second?.drop(1013);
    expect(timers.at(-1)?.ms).toBe(0);
    expect(statuses).toEqual([
      "connecting",
      "open",
      "reconnecting",
      "reconnecting",
      "open",
      "reconnecting",
    ]);
    socket.close();
    expect(statuses.at(-1)).toBe("closed");
  });
});

describe("snapshot seed", () => {
  it("maps every projection the snapshot carries, singletons under current", () => {
    const empty = {} as Record<string, never>;
    const snapshot = {
      tasks: empty,
      agents: empty,
      pullRequests: empty,
      actions: empty,
      messages: empty,
      accessRequests: empty,
      grants: empty,
      milestones: empty,
      milestoneReviews: empty,
      spec: null,
      teamProposals: empty,
      approvedTeam: null,
      draftMilestones: empty,
      draftTasks: empty,
      planChanges: empty,
      priorities: empty,
      gateRuns: empty,
      costs: empty,
      signins: empty,
      watchdog: empty,
      settings: { settings: {}, source: "file", changedAt: "t" },
      projectStatus: { status: "paused", reason: "budget", since: "t" },
    } as unknown as ProjectSnapshot;
    const seed = seedFromSnapshot(snapshot);
    expect(seed.spec).toEqual({});
    expect(seed.settings).toEqual({ current: { settings: {}, source: "file", changedAt: "t" } });
    expect(seed.projectStatus).toEqual({
      current: { status: "paused", reason: "budget", since: "t" },
    });
    // Every projection the page keeps is seeded (a new one cannot be forgotten here).
    expect(Object.keys(seed).sort()).toEqual(Object.keys(UI_PROJECTIONS).sort());
  });
});
