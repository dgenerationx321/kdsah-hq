import Database from "better-sqlite3";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { migrate } from "./migrate.js";
import { PROJECT_DB_MIGRATIONS } from "./migrations.js";
import { openProjectDb } from "./open-project-db.js";
import { PROJECT_DB_TABLES } from "./schema.js";
import { makeTempDir } from "./test-helpers.js";

interface ColumnInfo {
  name: string;
  notnull: 0 | 1;
  pk: number;
}

const temp = makeTempDir();
const opened: { close(): void }[] = [];
const open = (name = "project.db") => {
  const db = openProjectDb(join(temp.dir, name));
  opened.push(db);
  return db;
};

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});
afterAll(() => {
  temp.cleanup();
});

describe("project.db schema", () => {
  it("matches the Drizzle definitions column by column", () => {
    const { sqlite } = open("drift.db");
    for (const table of PROJECT_DB_TABLES) {
      const config = getTableConfig(table);
      const actual = sqlite.prepare(`PRAGMA table_info(${config.name})`).all() as ColumnInfo[];
      const describeActual = actual.map((c) => ({
        name: c.name,
        pk: c.pk > 0,
        notNull: c.pk > 0 ? true : c.notnull === 1,
      }));
      const describeDrizzle = config.columns.map((c) => ({
        name: c.name,
        pk: c.primary,
        notNull: c.primary ? true : c.notNull,
      }));
      expect(describeActual, config.name).toEqual(describeDrizzle);
    }
  });

  it("has every table the Drizzle schema declares and no others", () => {
    const { sqlite } = open("tables.db");
    const names = (
      sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((r) => r.name);
    expect(names).toEqual(PROJECT_DB_TABLES.map((t) => getTableConfig(t).name).sort());
  });

  it("creates the three §1.5 event indexes", () => {
    const { sqlite } = open("indexes.db");
    const indexes = (sqlite.prepare("PRAGMA index_list(events)").all() as { name: string }[]).map(
      (i) => i.name,
    );
    expect(indexes).toEqual(
      expect.arrayContaining(["idx_events_task", "idx_events_agent", "idx_events_type"]),
    );
  });

  it("sets WAL and the other pragmas", () => {
    const { sqlite } = open("pragmas.db");
    expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(sqlite.pragma("synchronous", { simple: true })).toBe(1);
    expect(sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(sqlite.pragma("busy_timeout", { simple: true })).toBe(5000);
  });
});

describe("migrations", () => {
  it("bring a fresh database to the latest version, and a second run changes nothing", () => {
    const first = open("migrate.db");
    expect(first.schemaVersion).toBe(PROJECT_DB_MIGRATIONS.at(-1)?.version);
    first.close();
    opened.pop();
    const second = open("migrate.db");
    expect(second.sqlite.prepare("SELECT COUNT(*) AS n FROM schema_version").get()).toEqual({
      n: 1,
    });
  });

  it("upgrade a version 1 database: later migrations add the message indexes (ADR 0008, ADR 0089)", () => {
    const path = join(temp.dir, "v1.db");
    const sqlite = new Database(path);
    migrate(sqlite, PROJECT_DB_MIGRATIONS.slice(0, 1), "project.db");
    sqlite.close();
    const upgraded = open("v1.db");
    expect(upgraded.schemaVersion).toBe(PROJECT_DB_MIGRATIONS.length);
    const indexes = upgraded.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages'")
      .all();
    expect(indexes).toEqual(
      expect.arrayContaining([
        { name: "idx_messages_thread" },
        { name: "idx_messages_inbox" },
        { name: "idx_messages_pair" },
      ]),
    );
  });

  it("refuse a database from a newer KDSah-HQ", () => {
    const path = join(temp.dir, "newer.db");
    const sqlite = new Database(path);
    sqlite.exec(
      "CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (99);",
    );
    try {
      expect(() => migrate(sqlite, PROJECT_DB_MIGRATIONS, "project.db")).toThrow(
        /schema version 99, newer than this KDSah-HQ supports/,
      );
    } finally {
      sqlite.close();
    }
  });

  it("leave the database unchanged when a migration fails", () => {
    const sqlite = new Database(join(temp.dir, "broken.db"));
    try {
      expect(() =>
        migrate(
          sqlite,
          [{ version: 1, sql: "CREATE TABLE ok (x); CREATE TABLE broken (" }],
          "test.db",
        ),
      ).toThrow(HqError);
      const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      expect(tables).toEqual([]);
    } finally {
      sqlite.close();
    }
  });
});
