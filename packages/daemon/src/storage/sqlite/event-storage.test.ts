import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createEventStore } from "@kdsah-hq/core";
import { describeEventStorageContract, rowFor } from "@kdsah-hq/core/testing";
import { HqError, type HqEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { createSqliteEventStorage } from "./event-storage.js";
import { openProjectDb, type ProjectDb } from "./open-project-db.js";
import { makeTempDir } from "./test-helpers.js";

const temp = makeTempDir();
let counter = 0;
const opened: ProjectDb[] = [];
const freshDb = (): ProjectDb => {
  counter += 1;
  const db = openProjectDb(join(temp.dir, `p${String(counter)}.db`));
  opened.push(db);
  return db;
};

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});
afterAll(() => {
  temp.cleanup();
});

const clock = { now: () => new Date("2026-11-30T12:00:00.000Z") };
const ev = (type: keyof typeof EVENT_FIXTURES): HqEvent => EVENT_FIXTURES[type] as HqEvent;

describeEventStorageContract("sqlite", () => {
  const db = freshDb();
  return { storage: db.storage };
});

describe("SQLite event store", () => {
  it("keeps every event after the database is closed and reopened", () => {
    const path = join(temp.dir, "reopen.db");
    const first = openProjectDb(path);
    createEventStore({ storage: first.storage, clock }).appendMany(
      [ev("task.created"), ev("task.assigned")],
      { actor: "hq" },
    );
    first.close();
    const second = openProjectDb(path);
    opened.push(second);
    const events = [...createEventStore({ storage: second.storage, clock }).since(0)];
    expect(events.map((e) => [e.id, e.type, e.actor])).toEqual([
      [1, "task.created", "hq"],
      [2, "task.assigned", "hq"],
    ]);
  });

  it("allows appending while iterating since(), across page boundaries", () => {
    const { storage } = freshDb();
    const store = createEventStore({ storage, clock, pageSize: 50 });
    store.appendMany(
      Array.from({ length: 120 }, () => ev("project.resumed")),
      { actor: "hq" },
    );
    let seen = 0;
    for (const event of store.since(0)) {
      seen += 1;
      if (event.id <= 3) store.append(ev("project.paused"), { actor: "hq" });
    }
    expect(seen).toBe(123);
  });

  it("turns a SQLite failure into a plain STORAGE_FAILED error", () => {
    const path = join(temp.dir, "readonly.db");
    openProjectDb(path).close();
    const sqlite = new Database(path, { readonly: true });
    try {
      const storage = createSqliteEventStorage(sqlite, drizzle({ client: sqlite }));
      let caught: unknown;
      try {
        storage.insertEvents([rowFor("project.resumed")]);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(HqError);
      expect((caught as HqError).code).toBe("STORAGE_FAILED");
      expect((caught as HqError).message).toMatch(/read-only while saving events/);
      expect((caught as HqError).fix).toMatch(/permissions/);
    } finally {
      sqlite.close();
    }
  });

  it("lets a non-SQLite error from inside a transaction through unchanged", () => {
    const { storage } = freshDb();
    const error = new HqError("ILLEGAL_TRANSITION", "nope");
    expect(() =>
      storage.transaction(() => {
        throw error;
      }),
    ).toThrow(error);
  });
});

describe("SQLite event store performance (loose CI budgets)", () => {
  it("appends 10,000 events in one batch, appends 10,000 one by one, and reads them back", () => {
    const { storage } = freshDb();
    const store = createEventStore({ storage, clock });
    const batch = Array.from({ length: 10_000 }, () => ev("tool.used"));

    let start = performance.now();
    store.appendMany(batch, { actor: "hq" });
    const batchMs = performance.now() - start;

    start = performance.now();
    for (const event of batch) store.append(event, { actor: "hq" });
    const singleMs = performance.now() - start;

    start = performance.now();
    let count = 0;
    for (const event of store.since(0)) count += event.id > 0 ? 1 : 0;
    const readMs = performance.now() - start;

    expect(count).toBe(20_000);
    // Guards against gross regressions (e.g. accidentally quadratic code), not exact speed: shared
    // CI runners are sometimes 10x slower than a laptop. Real budgets live in the Phase 3 perf suite.
    expect(batchMs).toBeLessThan(10_000);
    expect(singleMs).toBeLessThan(60_000);
    expect(readMs / 2).toBeLessThan(5_000);
  }, 180_000);
});
