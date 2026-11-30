import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { EventStorage } from "@kdsah-hq/shared";
import { createSqliteEventStorage } from "./event-storage.js";
import { withSqliteErrors } from "./errors.js";
import { migrate } from "./migrate.js";
import { PROJECT_DB_MIGRATIONS } from "./migrations.js";

export interface ProjectDb {
  storage: EventStorage;
  db: BetterSQLite3Database;
  sqlite: Database.Database;
  schemaVersion: number;
  close(): void;
}

/**
 * Opens (and creates or upgrades) a project's `project.db` (§1.5, §1.4 layout).
 *
 * WAL with `synchronous=NORMAL`: survives a process crash (the Phase 0 gate kills the daemon with
 * SIGKILL); only an OS crash or power loss can drop the last commits. See P0-03 plan.
 */
export const openProjectDb = (path: string): ProjectDb => {
  const sqlite = withSqliteErrors("opening the project database", () => new Database(path));
  try {
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = NORMAL");
    sqlite.pragma("foreign_keys = ON");
    sqlite.pragma("busy_timeout = 5000");
    const schemaVersion = migrate(sqlite, PROJECT_DB_MIGRATIONS, "project.db");
    const db = drizzle({ client: sqlite });
    return {
      storage: createSqliteEventStorage(sqlite, db),
      db,
      sqlite,
      schemaVersion,
      close: () => {
        sqlite.close();
      },
    };
  } catch (error) {
    sqlite.close();
    throw error;
  }
};
