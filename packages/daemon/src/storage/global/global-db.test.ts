import { getTableConfig } from "drizzle-orm/sqlite-core";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { makeTempDir } from "../sqlite/test-helpers.js";
import { openGlobalDb } from "./open-global-db.js";
import { GLOBAL_DB_MIGRATIONS } from "./migrations.js";
import { GLOBAL_DB_TABLES } from "./schema.js";

const temp = makeTempDir();
afterAll(() => {
  temp.cleanup();
});

describe("global.db", () => {
  it("matches the Drizzle schema column by column, and reopening is a no-op", () => {
    const path = join(temp.dir, "global.db");
    openGlobalDb(path).close();
    const db = openGlobalDb(path);
    try {
      for (const table of GLOBAL_DB_TABLES) {
        const config = getTableConfig(table);
        const actual = db.sqlite.prepare(`PRAGMA table_info(${config.name})`).all() as {
          name: string;
          notnull: 0 | 1;
          pk: number;
        }[];
        expect(
          actual.map((c) => ({ name: c.name, pk: c.pk > 0, notNull: c.pk > 0 || c.notnull === 1 })),
          config.name,
        ).toEqual(
          config.columns.map((c) => ({
            name: c.name,
            pk: c.primary,
            notNull: c.primary || c.notNull,
          })),
        );
      }
      expect(db.sqlite.prepare("SELECT version FROM schema_version").all()).toEqual([
        { version: GLOBAL_DB_MIGRATIONS.at(-1)?.version },
      ]);
    } finally {
      db.close();
    }
  });

  it("enforces the provider check from §1.5", () => {
    const db = openGlobalDb(join(temp.dir, "check.db"));
    try {
      expect(() =>
        db.sqlite
          .prepare(
            "INSERT INTO projects (id, name, repo_root, provider, created_at) VALUES ('a-123abc', 'A', '/a', 'bitbucket', 'now')",
          )
          .run(),
      ).toThrow(/CHECK constraint/);
    } finally {
      db.close();
    }
  });
});
