import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  createEventStore,
  createProjectionEngine,
  HQ_PROJECTIONS,
  replayFromZero,
  type HqProjections,
} from "@kdsah-hq/core";
import { HqError, parseEvent, type HqEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { openProjectDb, type ProjectDb } from "./open-project-db.js";
import { createSqliteProjectionSink } from "./projection-sink.js";
import { makeTempDir } from "./test-helpers.js";

const temp = makeTempDir();
const opened: ProjectDb[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});
afterAll(() => {
  temp.cleanup();
});

const clock = { now: () => new Date("2026-11-30T12:00:00.000Z") };
const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

const start = (name: string, registrations: HqProjections = HQ_PROJECTIONS) => {
  const db = openProjectDb(join(temp.dir, name));
  opened.push(db);
  const engine = createProjectionEngine({
    storage: db.storage,
    registrations,
    sink: createSqliteProjectionSink(db.db),
  });
  engine.rebuild();
  const store = createEventStore({
    storage: db.storage,
    clock,
    participants: [engine.participant],
  });
  return { db, engine, store };
};

const rows = (db: ProjectDb, table: string): unknown[] =>
  db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();

const happyPath: HqEvent[] = [
  ev("agent.hired"),
  ev("task.created"),
  ev("task.assigned"),
  ev("task.status", { from: "assigned", to: "in_progress" }),
  ev("pr.opened"),
  ev("task.status", { from: "in_progress", to: "checks" }),
];

describe("SQLite projection tables", () => {
  it("are filled in the same transaction as the events", () => {
    const { db, store } = start("fill.db");
    store.appendMany(happyPath, { actor: "hq" });
    expect(rows(db, "tasks")).toEqual([
      expect.objectContaining({
        id: "M1-T01",
        status: "checks",
        assignee: "meera",
        branch: "meera/M1-T01-add-greeting",
        pr_number: 1,
        size: 1,
        needs: "[]",
        files: '["src/hello.txt"]',
      }),
    ]);
    expect(rows(db, "agents")).toEqual([
      expect.objectContaining({ id: "meera", status: "provisioning", token_hash: "a".repeat(64) }),
    ]);
    expect(rows(db, "pull_requests")).toEqual([
      expect.objectContaining({ number: 1, task_id: "M1-T01", state: "open" }),
    ]);
  });

  it("write messages through to the messages table, and keep access state in memory", () => {
    const { db, engine, store } = start("messages.db");
    store.appendMany(
      [ev("message.sent", { toId: "meera" }), ev("access.requested"), ev("access.granted")],
      { actor: "hq" },
    );
    const messageId = String(EVENT_FIXTURES["message.sent"].messageId);
    expect(rows(db, "messages")).toEqual([
      expect.objectContaining({ id: messageId, to_id: "meera", delivered_at: null }),
    ]);
    store.append(ev("message.delivered", { messageId, agentId: "meera" }), { actor: "hq" });
    expect(rows(db, "messages")).toEqual([
      expect.objectContaining({ id: messageId, delivered_at: "2026-11-30T12:00:00.000Z" }),
    ]);
    // Delivered = settled (ADR 0008): history stays in the table, memory keeps only the queue.
    expect(engine.state("messages")[messageId]).toBeUndefined();
    expect(engine.state("accessRequests").req_domain1?.status).toBe("granted");
    expect(engine.state("grants").grant_dom1?.status).toBe("active");
  });

  it("are untouched by an illegal event, which is not stored either", () => {
    const { db, store } = start("illegal.db");
    store.appendMany(happyPath, { actor: "hq" });
    const before = { tasks: rows(db, "tasks"), events: rows(db, "events").length };
    expect(() =>
      store.append(ev("task.status", { from: "checks", to: "done" }), { actor: "hq" }),
    ).toThrow(HqError);
    expect(rows(db, "tasks")).toEqual(before.tasks);
    expect(rows(db, "events")).toHaveLength(before.events);
  });

  it("rebuild after reopening gives the same state as before and as a full replay", () => {
    const first = start("reopen.db");
    first.store.appendMany(happyPath, { actor: "hq" });
    const before = first.engine.state("tasks");
    first.db.close();
    opened.splice(opened.indexOf(first.db), 1);

    const second = start("reopen.db");
    const replayed = replayFromZero(HQ_PROJECTIONS, second.store.since(0));
    expect(second.engine.state("tasks")).toEqual(before);
    expect(second.engine.state("tasks")).toEqual(replayed.tasks);
    expect(second.engine.state("agents")).toEqual(replayed.agents);
  });

  const snapshotEvery = (every: number, version = 1): HqProjections => ({
    ...HQ_PROJECTIONS,
    tasks: {
      ...HQ_PROJECTIONS.tasks,
      version,
      projection: { ...HQ_PROJECTIONS.tasks.projection, snapshotEvery: every },
    },
  });

  it("are rewritten from events when a projection's format version changes", () => {
    const first = start("bump.db", snapshotEvery(1));
    first.store.appendMany(happyPath, { actor: "hq" });
    first.db.sqlite.prepare("UPDATE tasks SET status = 'garbage'").run();
    first.db.close();
    opened.splice(opened.indexOf(first.db), 1);

    const second = start("bump.db", snapshotEvery(1, 2));
    expect(rows(second.db, "tasks")).toEqual([expect.objectContaining({ status: "checks" })]);
  });

  it("refuse a message id that was already used by a delivered message", () => {
    const { db, store } = start("message-reuse.db");
    store.appendMany(
      [
        ev("message.sent", { messageId: "msg_000001", toId: "meera" }),
        ev("message.delivered", { messageId: "msg_000001", agentId: "meera" }),
      ],
      { actor: "hq" },
    );
    const before = { messages: rows(db, "messages"), events: rows(db, "events").length };
    expect(() =>
      store.append(ev("message.sent", { messageId: "msg_000001", toId: "ravi" }), { actor: "hq" }),
    ).toThrow(/Message msg_000001 already exists/);
    expect(rows(db, "messages")).toEqual(before.messages);
    expect(rows(db, "events")).toHaveLength(before.events);
  });

  it("settle messages to the user at once: in the table, never in the agents' queue", () => {
    const { db, engine, store } = start("message-user.db");
    store.append(ev("message.sent", { messageId: "msg_000009", toId: "user" }), { actor: "hq" });
    expect(rows(db, "messages")).toEqual([
      expect.objectContaining({ id: "msg_000009", to_id: "user" }),
    ]);
    expect(engine.state("messages")).toEqual({});
    expect(() =>
      store.append(ev("message.sent", { messageId: "msg_000009", toId: "user" }), { actor: "hq" }),
    ).toThrow(/already exists/);
  });

  it("keep delivered messages when the messages table is rewritten after a format change", () => {
    const messagesEvery = (version: number): HqProjections => ({
      ...HQ_PROJECTIONS,
      messages: {
        ...HQ_PROJECTIONS.messages,
        version,
        projection: { ...HQ_PROJECTIONS.messages.projection, snapshotEvery: 1 },
      },
    });
    const first = start("messages-bump.db", messagesEvery(1));
    first.store.appendMany(
      [
        ev("message.sent", { messageId: "msg_000001", toId: "meera" }),
        ev("message.sent", { messageId: "msg_000002", toId: "meera" }),
        ev("message.delivered", { messageId: "msg_000001", agentId: "meera" }),
      ],
      { actor: "hq" },
    );
    first.db.close();
    opened.splice(opened.indexOf(first.db), 1);

    const second = start("messages-bump.db", messagesEvery(2));
    expect(rows(second.db, "messages")).toEqual([
      expect.objectContaining({ id: "msg_000001", delivered_at: "2026-11-30T12:00:00.000Z" }),
      expect.objectContaining({ id: "msg_000002", delivered_at: null }),
    ]);
    expect(Object.keys(second.engine.state("messages"))).toEqual(["msg_000002"]);
  });

  it("are rewritten from events when the snapshot is damaged", () => {
    const first = start("damaged.db", snapshotEvery(1));
    first.store.appendMany(happyPath, { actor: "hq" });
    first.db.sqlite
      .prepare("UPDATE snapshots SET state = '{trunc' WHERE projection = 'tasks'")
      .run();
    first.db.close();
    opened.splice(opened.indexOf(first.db), 1);

    const second = start("damaged.db", snapshotEvery(1));
    expect(second.engine.state("tasks")).toEqual(
      replayFromZero(HQ_PROJECTIONS, second.store.since(0)).tasks,
    );
  });

  it("are left alone on restart when there is no snapshot yet", () => {
    const first = start("nosnap.db");
    first.store.appendMany(happyPath, { actor: "hq" });
    // A sentinel only survives the restart if nothing rewrites the table.
    first.db.sqlite.prepare("UPDATE tasks SET title = 'sentinel'").run();
    first.db.close();
    opened.splice(opened.indexOf(first.db), 1);

    const second = start("nosnap.db");
    expect(rows(second.db, "tasks")).toEqual([expect.objectContaining({ title: "sentinel" })]);
  });
});
