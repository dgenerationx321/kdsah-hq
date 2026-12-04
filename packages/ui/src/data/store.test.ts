import { describe, expect, it } from "vitest";
import type { ProjectSnapshot } from "@kdsah-hq/shared";
import { ApiError, type Api } from "./api.js";
import type { ProjectSocketHandlers, SocketInput } from "./socket.js";
import { createHq } from "./store.js";

/** The store's connection logic (ADR 0048) with a fake API and a fake socket opener. */

const empty = {} as Record<string, never>;
const snapshotAt = (lastEventId: number): ProjectSnapshot =>
  ({
    project: { id: "shop-7f3a2c", name: "Shop" },
    lastEventId,
    tasks: empty,
    agents: empty,
    pullRequests: empty,
    actions: empty,
    messages: empty,
    accessRequests: empty,
    grants: empty,
    networkBlocked: empty,
    sessions: null,
    allowlists: empty,
    networkConfigError: null,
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
    settings: null,
    projectStatus: null,
  }) as unknown as ProjectSnapshot;

/** An event no UI projection changes: only the ids matter here. */
const event = (id: number) => ({
  id,
  at: "2026-12-04T10:00:00.000Z",
  actor: "hq",
  type: "project.paused",
  reason: "user",
});

const world = () => {
  const sockets: { input: SocketInput; closed: boolean; terms: string[] }[] = [];
  let snapshotCalls = 0;
  let nextSnapshot = 5;
  let release: (() => void) | undefined;
  let hold = false;
  let limitsStatus = 200;
  let snapshotFails = false;
  const api = {
    projects: () => Promise.resolve([]),
    limits: () =>
      limitsStatus === 200
        ? Promise.resolve({ machine: { runningAgents: 0, maxAgents: 2 }, accounts: [] })
        : Promise.reject(new ApiError(401, "UNAUTHORIZED", "no")),
    snapshot: async () => {
      snapshotCalls += 1;
      if (hold) await new Promise<void>((done) => (release = done));
      if (snapshotFails) throw new ApiError(500, "INTERNAL", "database is locked");
      return snapshotAt(nextSnapshot);
    },
  } as unknown as Api;
  const timers: (() => void)[] = [];
  const hq = createHq({
    token: () => "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    setTimer: (fn) => timers.push(fn),
    clearTimer: (handle) => {
      if (typeof handle === "number") timers[handle - 1] = () => undefined;
    },
    api: () => api,
    openSocket: (input) => {
      const entry = { input, closed: false, terms: [] as string[] };
      sockets.push(entry);
      return {
        resumeFrom: () => undefined,
        subscribeTerminal: (agentId: string) => {
          entry.terms.push(`sub:${agentId}`);
        },
        unsubscribeTerminal: (agentId: string) => {
          entry.terms.push(`unsub:${agentId}`);
        },
        close: () => {
          entry.closed = true;
        },
      };
    },
  });
  const handlers = (i: number): ProjectSocketHandlers => {
    const h = sockets[i]?.input.handlers;
    if (h === undefined) throw new Error(`no socket ${String(i)}`);
    return h;
  };
  return {
    hq,
    sockets,
    handlers,
    snapshots: () => snapshotCalls,
    setSnapshot: (n: number) => (nextSnapshot = n),
    hold: (on: boolean) => (hold = on),
    release: () => release?.(),
    refuseToken: () => (limitsStatus = 401),
    failSnapshots: (on: boolean) => (snapshotFails = on),
    /** Runs every pending timer (the hold grace). */
    runTimers: () => {
      for (const fn of timers.splice(0)) fn();
    },
  };
};

const tick = () => new Promise((done) => setTimeout(done, 0));

describe("store", () => {
  it("takes one snapshot on a divergence and then follows a fresh socket", async () => {
    const w = world();
    await w.hq.boot();
    await w.hq.openProject("shop-7f3a2c");
    expect(w.sockets).toHaveLength(1);
    w.handlers(0).onEvents(5, [event(6)] as never);
    expect(w.hq.store.getState().connections["shop-7f3a2c"]?.lastEventId).toBe(6);
    // A gap: one resync starts; batches arriving meanwhile are ignored, not new snapshots.
    w.hold(true);
    w.setSnapshot(9);
    w.handlers(0).onEvents(8, [event(9)] as never);
    w.handlers(0).onEvents(9, [event(10)] as never);
    w.handlers(0).onEvents(10, [event(11)] as never);
    await tick();
    expect(w.snapshots()).toBe(2);
    expect(w.sockets[0]?.closed).toBe(true);
    w.release();
    await tick();
    // A fresh connection replays from the new snapshot.
    expect(w.sockets).toHaveLength(2);
    expect(w.sockets[1]?.input.lastEventId()).toBe(9);
    w.handlers(1).onEvents(9, [event(10), event(11)] as never);
    expect(w.hq.store.getState().connections["shop-7f3a2c"]?.lastEventId).toBe(11);
  });

  it("never leaves a socket behind when a project is closed while it opens (StrictMode)", async () => {
    const w = world();
    await w.hq.boot();
    w.hold(true);
    const first = w.hq.openProject("shop-7f3a2c");
    w.hq.closeProject("shop-7f3a2c");
    w.hold(false);
    const second = w.hq.openProject("shop-7f3a2c");
    w.release();
    await Promise.all([first, second]);
    // Only the second open got a socket.
    expect(w.sockets).toHaveLength(1);
    w.hq.closeProject("shop-7f3a2c");
    expect(w.sockets[0]?.closed).toBe(true);
    expect(w.hq.store.getState().connections).toEqual({});
  });

  it("checks the token when the socket is refused, and gives up the session on a 401", async () => {
    const w = world();
    await w.hq.boot();
    await w.hq.openProject("shop-7f3a2c");
    w.refuseToken();
    w.handlers(0).onRefused?.();
    await tick();
    expect(w.hq.store.getState().auth).toBe("missing");
    expect(w.sockets[0]?.closed).toBe(true);
  });

  it("boots once, however many times it is asked", async () => {
    const w = world();
    const a = w.hq.boot();
    const b = w.hq.boot();
    expect(a).toBe(b);
    await a;
    expect(w.hq.store.getState().auth).toBe("ready");
  });

  it("keeps a held project open across screens and closes it after the last release", async () => {
    const w = world();
    const id = "shop-7f3a2c";
    // Held before the token is known: opened once boot finishes.
    const lobby = w.hq.hold(id);
    await w.hq.boot();
    await tick();
    expect(w.snapshots()).toBe(1);
    // The Lobby releases and the project screen holds in the same commit: no new snapshot.
    lobby();
    const screen = w.hq.hold(id);
    w.runTimers();
    await tick();
    expect(w.snapshots()).toBe(1);
    expect(w.sockets[0]?.closed).toBe(false);
    // A second release of the same hold changes nothing.
    screen();
    screen();
    expect(w.sockets[0]?.closed).toBe(false);
    w.runTimers();
    expect(w.sockets[0]?.closed).toBe(true);
    expect(w.hq.store.getState().connections).toEqual({});
  });

  it("retries a project whose snapshot failed when a screen holds it again", async () => {
    const w = world();
    const id = "shop-7f3a2c";
    await w.hq.boot();
    w.failSnapshots(true);
    const lobby = w.hq.hold(id);
    await tick();
    expect(w.hq.store.getState().connections[id]?.status).toBe("error");
    // The next screen holds it within the grace: a fresh start, the old message gone.
    w.failSnapshots(false);
    lobby();
    w.hq.hold(id);
    await tick();
    const connection = w.hq.store.getState().connections[id];
    expect(connection?.error).toBeUndefined();
    expect(connection?.lastEventId).toBe(5);
    expect(w.sockets).toHaveLength(1);
  });

  it("follows a terminal, clears on each history, re-follows for a late listener and after a resync", async () => {
    const w = world();
    await w.hq.boot();
    await w.hq.openProject("shop-7f3a2c");
    const seen: string[] = [];
    const listen = (tag: string) =>
      w.hq.terminal("shop-7f3a2c", "meera", (chunk) => {
        seen.push("reset" in chunk ? `${tag}:reset` : `${tag}:${chunk.data}`);
      });
    const stopA = listen("a");
    expect(w.sockets[0]?.terms).toEqual(["sub:meera"]);
    w.handlers(0).onTerminal("meera", "history", true);
    w.handlers(0).onTerminal("meera", "chunk", false);
    w.handlers(0).onTerminal("ravi", "not followed", false);
    expect(seen).toEqual(["a:reset", "a:history", "a:chunk"]);
    // A second view follows again, so both get a fresh history.
    seen.length = 0;
    const stopB = listen("b");
    expect(w.sockets[0]?.terms).toEqual(["sub:meera", "unsub:meera", "sub:meera"]);
    w.handlers(0).onTerminal("meera", "history 2", true);
    expect(seen).toEqual(["a:reset", "a:history 2", "b:reset", "b:history 2"]);
    // A resync opens a fresh socket, which follows the terminal again.
    w.handlers(0).onEvents(5, [event(6)] as never);
    w.setSnapshot(9);
    w.handlers(0).onEvents(8, [event(9)] as never);
    await tick();
    await tick();
    expect(w.sockets).toHaveLength(2);
    expect(w.sockets[1]?.terms).toEqual(["sub:meera"]);
    stopA();
    stopA();
    expect(w.sockets[1]?.terms).toEqual(["sub:meera"]);
    stopB();
    expect(w.sockets[1]?.terms).toEqual(["sub:meera", "unsub:meera"]);
  });
});
