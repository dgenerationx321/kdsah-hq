import {
  HqError,
  isHqError,
  parseEvent,
  TaskStatusSchema,
  type TaskStatus,
  toEventRow,
  type EventStorage,
  type HqEvent,
  type Logger,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { createEventStore } from "../events/event-store.js";
import { createMemoryStorage } from "../testing/memory-storage.js";
import {
  createProjectionEngine,
  replayFromZero,
  type ProjectionSink,
  type Registrations,
} from "./engine.js";
import { HQ_PROJECTIONS, withSnapshotEvery } from "./index.js";
import { TASK_STATUS_MOVES } from "./machines.js";
import type { TasksState } from "./tasks.js";

const clock = { now: () => new Date("2026-11-30T12:00:00.000Z") };
const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

const spySink = () => {
  const table = () => ({ write: vi.fn(), replaceAll: vi.fn() });
  return { tasks: table(), agents: table(), pullRequests: table(), actions: table() };
};

const setup = <R extends Registrations>(
  registrations: R,
  options: { storage?: EventStorage; sink?: ProjectionSink<R>; logger?: Logger } = {},
) => {
  const storage = options.storage ?? createMemoryStorage();
  const engine = createProjectionEngine({
    storage,
    registrations,
    ...(options.sink === undefined ? {} : { sink: options.sink }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
  engine.rebuild();
  const store = createEventStore({ storage, clock, participants: [engine.participant] });
  return { storage, engine, store };
};

describe("projection engine at append time", () => {
  it("rejects an illegal event: nothing stored, no table write, state and subscribers untouched", () => {
    const sink = spySink();
    const { engine, store } = setup(HQ_PROJECTIONS, { sink });
    store.append(ev("task.created"), { actor: "hq" });
    sink.tasks.write.mockClear();
    const delivered = vi.fn();
    store.subscribe(delivered);
    const before = engine.state("tasks");

    expect(() =>
      store.append(ev("task.status", { from: "todo", to: "done" }), { actor: "hq" }),
    ).toThrow(HqError);
    expect([...store.since(0)]).toHaveLength(1);
    expect(sink.tasks.write).not.toHaveBeenCalled();
    expect(engine.state("tasks")).toBe(before);
    expect(delivered).not.toHaveBeenCalled();
  });

  it("writes only changed rows, only to the projections that changed", () => {
    const sink = spySink();
    const { store } = setup(HQ_PROJECTIONS, { sink });
    store.appendMany(
      [ev("task.created"), ev("task.created", { taskId: "M1-T02" }), ev("project.paused")],
      { actor: "hq" },
    );
    store.append(ev("task.assigned"), { actor: "hq" });
    expect(sink.tasks.write).toHaveBeenCalledTimes(2);
    expect(sink.tasks.write.mock.calls[1]?.[0]).toEqual({
      upserts: [expect.objectContaining({ id: "M1-T01", status: "assigned" })],
      deletes: [],
    });
    expect(sink.agents.write).not.toHaveBeenCalled();
  });

  it("takes a snapshot every snapshotEvery events, in the append transaction", () => {
    const { storage, store } = setup(withSnapshotEvery(2));
    store.append(ev("task.created"), { actor: "hq" });
    expect(storage.getSnapshot("tasks")).toBeUndefined();
    store.append(ev("project.paused"), { actor: "user" });
    expect(storage.getSnapshot("tasks")).toMatchObject({
      lastEventId: 2,
      version: HQ_PROJECTIONS.tasks.version,
    });
    expect(JSON.parse(storage.getSnapshot("tasks")?.state ?? "{}")).toHaveProperty("M1-T01");
  });

  it("refuses to stage before rebuild", () => {
    const storage = createMemoryStorage();
    const engine = createProjectionEngine({ storage, registrations: HQ_PROJECTIONS });
    const store = createEventStore({ storage, clock, participants: [engine.participant] });
    expect(() => store.append(ev("task.created"), { actor: "hq" })).toThrow(/rebuilt before/);
  });
});

describe("rebuild", () => {
  it("starts from the latest snapshot and replays only the events after it", () => {
    const { storage, store, engine } = setup(withSnapshotEvery(2));
    store.appendMany([ev("task.created"), ev("agent.hired")], { actor: "hq" });
    store.append(ev("task.assigned"), { actor: "hq" });

    const readSince = vi.spyOn(storage, "readSince");
    const again = createProjectionEngine({ storage, registrations: withSnapshotEvery(2) });
    again.rebuild();
    expect(readSince.mock.calls[0]?.[0]).toBe(2);
    expect(again.state("tasks")).toEqual(engine.state("tasks"));
    expect(again.state("agents")).toEqual(engine.state("agents"));
  });

  it("replays everything and rewrites tables when the snapshot format changed", () => {
    const { storage, store } = setup(withSnapshotEvery(1));
    store.append(ev("task.created"), { actor: "hq" });
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn() };
    const sink = spySink();
    const bumped = {
      ...withSnapshotEvery(1),
      tasks: { ...withSnapshotEvery(1).tasks, version: HQ_PROJECTIONS.tasks.version + 1 },
    };
    const engine = createProjectionEngine({ storage, registrations: bumped, sink, logger });
    engine.rebuild();
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(sink.tasks.replaceAll).toHaveBeenCalledWith([expect.objectContaining({ id: "M1-T01" })]);
    expect(sink.agents.replaceAll).not.toHaveBeenCalled();
    expect(engine.state("tasks")).toHaveProperty("M1-T01");
  });

  it("stops with a clear error if history cannot be replayed", () => {
    const storage = createMemoryStorage();
    storage.insertEvents([
      toEventRow(ev("task.status", { from: "todo", to: "done" }), {
        at: clock.now().toISOString(),
        actor: "hq",
      }),
    ]);
    const engine = createProjectionEngine({ storage, registrations: HQ_PROJECTIONS });
    expect(() => {
      engine.rebuild();
    }).toThrow(/Event 1 \(task.status\) could not be replayed in the tasks projection/);
  });
});

describe("snapshot + tail equals replay from zero (property)", () => {
  const taskIds = ["M1-T01", "M1-T02"] as const;
  const statuses = TaskStatusSchema.options;

  /**
   * An intent becomes an event when its batch is built. `move` follows one of the task's legal edges
   * from its current state, so histories reach deep states; the other intents are fixed events or
   * deliberately random (mostly illegal) moves, which the engine must reject cleanly.
   */
  type Intent =
    | { kind: "event"; event: HqEvent }
    | { kind: "move"; taskId: (typeof taskIds)[number]; pick: number }
    | { kind: "forward"; taskId: (typeof taskIds)[number] };

  /** The happy-path step from each state (§2.1), so some histories reach done and reverted. */
  const FORWARD: Partial<Record<TaskStatus, TaskStatus>> = {
    assigned: "in_progress",
    in_progress: "checks",
    checks: "gates",
    gates: "ready_to_merge",
    ready_to_merge: "done",
    reverted: "todo",
  };

  const fixedEvent: fc.Arbitrary<HqEvent> = fc.oneof(
    fc.constantFrom(...taskIds).map((taskId) => ev("task.created", { taskId })),
    fc
      .tuple(
        fc.constantFrom(...taskIds),
        fc.constantFrom(...statuses),
        fc.constantFrom(...statuses),
      )
      .map(([taskId, from, to]) => ev("task.status", { taskId, from, to })),
    fc.constant(ev("agent.hired")),
    fc
      .constantFrom("idle", "working", "stopped", "offline")
      .map((status) => ev("agent.state", { status, reason: undefined, resetAt: undefined })),
    fc
      .tuple(fc.constantFrom(1, 2), fc.constantFrom(...taskIds))
      .map(([prNumber, taskId]) => ev("pr.opened", { prNumber, taskId })),
    fc.constantFrom(1, 2).map((prNumber) => ev("pr.merged", { prNumber })),
    fc.constant(ev("gate.failed", { gate: "qa" })),
    fc.constant(ev("project.paused")),
    // Messages, access requests and grants (P1-02); duplicates and unknown ids are illegal and dropped.
    fc
      .constantFrom("msg_000001", "msg_000002")
      .map((messageId) => ev("message.sent", { messageId, toId: "meera" })),
    fc
      .constantFrom("msg_000001", "msg_000002")
      .map((messageId) => ev("message.delivered", { messageId, agentId: "meera" })),
    fc.constant(ev("access.requested")),
    fc.constant(ev("access.granted")),
    fc.constant(ev("access.revoked")),
    fc.constant(ev("action.resolved", { actionId: "act_access1", resolution: "denied" })),
  );

  const intentArb: fc.Arbitrary<Intent> = fc.oneof(
    { weight: 1, arbitrary: fixedEvent.map((event) => ({ kind: "event" as const, event })) },
    {
      weight: 8,
      arbitrary: fc
        .tuple(fc.constantFrom(...taskIds), fc.nat())
        .map(([taskId, pick]) => ({ kind: "move" as const, taskId, pick })),
    },
    {
      weight: 8,
      arbitrary: fc
        .constantFrom(...taskIds)
        .map((taskId) => ({ kind: "forward" as const, taskId })),
    },
  );

  /** Turns a `move` intent into the next legal event for that task (or a create if it is new). */
  const toEvent = (intent: Intent, tasks: TasksState): HqEvent => {
    if (intent.kind === "event") return intent.event;
    const task = tasks[intent.taskId];
    if (task === undefined) return ev("task.created", { taskId: intent.taskId });
    if (intent.kind === "forward") {
      if (task.status === "todo") {
        return ev("task.assigned", { taskId: task.id, branch: `meera/${task.id}` });
      }
      if (task.status === "done") return ev("task.reverted", { taskId: task.id });
      const to = task.status === "blocked" ? task.blockedFrom : FORWARD[task.status];
      if (to !== undefined) return ev("task.status", { taskId: task.id, from: task.status, to });
      return ev("project.paused");
    }
    const options: HqEvent[] = [
      ...TASK_STATUS_MOVES[task.status].map((to) =>
        ev("task.status", { taskId: task.id, from: task.status, to }),
      ),
      ...(task.status === "blocked" && task.blockedFrom !== undefined
        ? [ev("task.status", { taskId: task.id, from: "blocked", to: task.blockedFrom })]
        : []),
      ...(task.status === "todo"
        ? [ev("task.assigned", { taskId: task.id, branch: `meera/${task.id}` })]
        : []),
      ...(task.status === "done" ? [ev("task.reverted", { taskId: task.id })] : []),
    ];
    return options[intent.pick % options.length] ?? ev("project.paused");
  };

  it("holds for random histories, batch sizes and snapshot intervals", () => {
    const depth = { maxStored: 0, statuses: new Set<string>() };
    fc.assert(
      fc.property(
        fc.array(fc.array(intentArb, { minLength: 1, maxLength: 2 }), {
          maxLength: 80,
          size: "large",
        }),
        fc.integer({ min: 1, max: 7 }),
        (batches, every) => {
          const registrations = withSnapshotEvery(every);
          const { storage, store, engine } = setup(registrations);
          for (const batch of batches) {
            const events = batch.map((intent) => toEvent(intent, engine.state("tasks")));
            try {
              store.appendMany(events, { actor: "hq" });
            } catch (error) {
              if (!(isHqError(error) && error.code === "ILLEGAL_TRANSITION")) throw error;
            }
          }
          const history = [...store.since(0)];
          depth.maxStored = Math.max(depth.maxStored, history.length);
          for (const e of history) {
            if (e.type === "task.status") depth.statuses.add(e.to);
            if (e.type === "task.created") depth.statuses.add("todo");
            if (e.type === "task.assigned") depth.statuses.add("assigned");
            if (e.type === "task.reverted") depth.statuses.add("reverted");
          }

          const expected = replayFromZero(registrations, history);
          const rebuilt = createProjectionEngine({ storage, registrations });
          rebuilt.rebuild();
          for (const name of Object.keys(registrations) as (keyof typeof registrations)[]) {
            expect(engine.state(name)).toEqual(expected[name]);
            expect(rebuilt.state(name)).toEqual(expected[name]);
          }
        },
      ),
      { numRuns: 300 },
    );
    // Guard against a generator that only ever produces shallow histories: every task state must
    // be reached somewhere, and some histories must be long.
    expect(depth.maxStored).toBeGreaterThan(40);
    expect([...depth.statuses].sort()).toEqual([...statuses].sort());
  });
});
