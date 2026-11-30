import type Database from "better-sqlite3";
import { HqError } from "@kdsah-hq/shared";
import type { Migration } from "./migrations.js";

const currentVersion = (db: Database.Database): number => {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'")
    .get();
  if (table === undefined) return 0;
  const row = db.prepare("SELECT MAX(version) AS version FROM schema_version").get() as
    { version: number | null } | undefined;
  return row?.version ?? 0;
};

/**
 * Applies pending migrations in order, each in its own transaction, and records the version.
 * A database newer than this build is refused rather than touched.
 */
export const migrate = (
  db: Database.Database,
  migrations: readonly Migration[],
  label: string,
): number => {
  const latest = migrations.at(-1)?.version ?? 0;
  const from = currentVersion(db);
  if (from > latest) {
    throw new HqError(
      "STORAGE_MIGRATION_FAILED",
      `${label} is at schema version ${String(from)}, newer than this KDSah-HQ supports (${String(latest)})`,
      { fix: "Update KDSah-HQ: npx kdsah-hq@latest" },
    );
  }
  for (const migration of migrations) {
    if (migration.version <= from) continue;
    try {
      db.transaction(() => {
        db.exec(migration.sql);
        db.prepare("DELETE FROM schema_version").run();
        db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(migration.version);
      })();
    } catch (cause) {
      throw new HqError(
        "STORAGE_MIGRATION_FAILED",
        `Could not upgrade ${label} to schema version ${String(migration.version)}`,
        { cause, fix: "Report this with the daemon log; the database was left unchanged." },
      );
    }
  }
  return latest;
};
