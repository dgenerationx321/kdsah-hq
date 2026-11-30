import { HqError, type HqEvent, type Logger, type StoredEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { describe, expect, it, vi } from "vitest";
import { createMemoryStorage } from "../testing/memory-storage.js";
import { describeEventStorageContract } from "../testing/event-storage-contract.js";
import { createEventStore, type EventStoreDeps } from "./event-store.js";

const NOW = new Date("2026-11-30T12:00:00.000Z");
const clock = { now: () => NOW };

const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  ({ ...EVENT_FIXTURES[type], ...overrides }) as HqEvent;

const fakeLogger = (): Logger & { error: ReturnType<typeof vi.fn> } => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => logger,
  };
  return logger;
};

const makeStore = (overrides: Partial<EventStoreDeps> = {}) => {
  const storage = createMemoryStorage();
  return { storage, store: createEventStore({ storage, clock, ...overrides }) };
};

describeEventStorageContract("memory", () => ({ storage: createMemoryStorage() }));

describe("append", () => {
  it("returns the stored event with id, clock time and actor", () => {
    const { store } = makeStore();
    const stored = store.append(ev("task.created"), { actor: "hq" });
    expect(stored).toMatchObject({
      id: 1,
      at: NOW.toISOString(),
      actor: "hq",
      type: "task.created",
    });
  });

  it("uses the given time when provided", () => {
    const { store } = makeStore();
    const at = "2026-01-01T00:00:00.000Z";
    expect(store.append(ev("project.resumed"), { actor: "user", at }).at).toBe(at);
  });

  it("assigns increasing ids and since(0) returns everything in order", () => {
    const { store } = makeStore();
    store.append(ev("project.paused"), { actor: "user" });
    store.append(ev("project.resumed"), { actor: "user" });
    expect([...store.since(0)].map((e) => [e.id, e.type])).toEqual([
      [1, "project.paused"],
      [2, "project.resumed"],
    ]);
  });

  it("rejects an invalid event with EVENT_INVALID and stores nothing", () => {
    const { store } = makeStore();
    expect(() => store.append(ev("task.status", { to: "exploded" }), { actor: "hq" })).toThrow(
      HqError,
    );
    expect([...store.since(0)]).toEqual([]);
  });
});

describe("appendMany", () => {
  it("stores all events in one batch with one timestamp", () => {
    const { store } = makeStore();
    const stored = store.appendMany([ev("task.created"), ev("task.assigned")], { actor: "hq" });
    expect(stored.map((e) => e.id)).toEqual([1, 2]);
    expect(new Set(stored.map((e) => e.at))).toEqual(new Set([NOW.toISOString()]));
  });

  it("is atomic: one invalid event means none are stored, and the error names its index", () => {
    const { store } = makeStore();
    expect(() =>
      store.appendMany([ev("task.created"), ev("task.status", { taskId: "bad" })], { actor: "hq" }),
    ).toThrow(/Event 1 in the batch is not valid/);
    expect([...store.since(0)]).toEqual([]);
  });

  it("returns an empty list for an empty batch", () => {
    const { store } = makeStore();
    expect(store.appendMany([], { actor: "hq" })).toEqual([]);
  });
});

describe("since", () => {
  it("filters by type and by task", () => {
    const { store } = makeStore();
    store.appendMany(
      [ev("task.created"), ev("task.status"), ev("task.status", { taskId: "M1-T02" })],
      { actor: "hq" },
    );
    expect([...store.since(0, { types: ["task.status"] })]).toHaveLength(2);
    expect([...store.since(0, { taskId: "M1-T02" })]).toHaveLength(1);
    expect([...store.since(1)].map((e) => e.id)).toEqual([2, 3]);
  });

  it("pages through results and returns every event exactly once", () => {
    const { store } = makeStore({ pageSize: 3 });
    store.appendMany(
      Array.from({ length: 10 }, () => ev("project.resumed")),
      { actor: "hq" },
    );
    expect([...store.since(0)].map((e) => e.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("is lazy: nothing is read until iteration starts", () => {
    const { store, storage } = makeStore();
    const spy = vi.spyOn(storage, "readSince");
    const iterable = store.since(0);
    expect(spy).not.toHaveBeenCalled();
    Array.from(iterable);
    expect(spy).toHaveBeenCalledOnce();
  });
});

describe("participants", () => {
  const participant = (stage: (stored: readonly StoredEvent[]) => void = () => undefined) => ({
    stage: vi.fn(stage),
    commit: vi.fn(),
    abort: vi.fn(),
  });

  it("see stored events (with ids) inside the transaction, then commit before subscribers", () => {
    const order: string[] = [];
    const p = participant((stored) => order.push(`stage:${stored.map((e) => e.id).join(",")}`));
    p.commit.mockImplementation(() => order.push("commit"));
    const { store } = makeStore({ participants: [p] });
    store.subscribe((e) => order.push(`deliver:${String(e.id)}`));
    store.appendMany([ev("task.created"), ev("task.assigned")], { actor: "hq" });
    expect(order).toEqual(["stage:1,2", "commit", "deliver:1", "deliver:2"]);
    expect(p.abort).not.toHaveBeenCalled();
  });

  it("reject the append by throwing: nothing stored or delivered, every participant aborted", () => {
    const rejecting = participant(() => {
      throw new HqError("ILLEGAL_TRANSITION", "not allowed");
    });
    const bystander = participant();
    const { store } = makeStore({ participants: [bystander, rejecting] });
    const seen: StoredEvent[] = [];
    store.subscribe((e) => seen.push(e));
    expect(() =>
      store.appendMany([ev("task.created"), ev("task.status")], { actor: "hq" }),
    ).toThrow("not allowed");
    expect([...store.since(0)]).toEqual([]);
    expect(seen).toEqual([]);
    expect(bystander.abort).toHaveBeenCalledOnce();
    expect(rejecting.abort).toHaveBeenCalledOnce();
    expect(bystander.commit).not.toHaveBeenCalled();
  });

  it("are not called for an event that fails validation", () => {
    const p = participant();
    const { store } = makeStore({ participants: [p] });
    expect(() => store.append(ev("task.status", { to: "exploded" }), { actor: "hq" })).toThrow();
    expect(p.stage).not.toHaveBeenCalled();
  });
});

describe("subscribe", () => {
  it("delivers each committed event once, in order, until unsubscribed", () => {
    const { store } = makeStore();
    const seen: number[] = [];
    const unsubscribe = store.subscribe((e) => seen.push(e.id));
    store.appendMany([ev("project.paused"), ev("project.resumed")], { actor: "user" });
    unsubscribe();
    store.append(ev("project.paused"), { actor: "user" });
    expect(seen).toEqual([1, 2]);
  });

  it("logs and skips a throwing subscriber; others still run and the append succeeds", () => {
    const logger = fakeLogger();
    const { store } = makeStore({ logger });
    const seen: number[] = [];
    store.subscribe(() => {
      throw new Error("bad subscriber");
    });
    store.subscribe((e) => seen.push(e.id));
    expect(store.append(ev("project.paused"), { actor: "user" }).id).toBe(1);
    expect(seen).toEqual([1]);
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it("delivers an append made from inside a subscriber after the current event, in order", () => {
    const { store } = makeStore();
    const first: number[] = [];
    const second: number[] = [];
    store.subscribe((e) => {
      first.push(e.id);
      if (e.type === "task.created") store.append(ev("task.assigned"), { actor: "hq" });
    });
    store.subscribe((e) => second.push(e.id));
    store.appendMany([ev("task.created"), ev("task.status")], { actor: "hq" });
    expect(first).toEqual([1, 2, 3]);
    expect(second).toEqual([1, 2, 3]);
  });
});
