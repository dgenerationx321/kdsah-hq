import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { withSqliteErrors } from "../sqlite/errors.js";
import { migrate } from "../sqlite/migrate.js";
import { GLOBAL_DB_MIGRATIONS } from "./migrations.js";

export interface GlobalDb {
  db: BetterSQLite3Database;
  sqlite: Database.Database;
  close(): void;
}

/** Opens (creating or upgrading) `~/.kdsah-hq/global.db`: projects, account metadata, settings. */
export const openGlobalDb = (path: string): GlobalDb => {
  const sqlite = withSqliteErrors("opening the global database", () => new Database(path));
  try {
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = NORMAL");
    sqlite.pragma("foreign_keys = ON");
    sqlite.pragma("busy_timeout = 5000");
    migrate(sqlite, GLOBAL_DB_MIGRATIONS, "global.db");
    return {
      db: drizzle({ client: sqlite }),
      sqlite,
      close: () => {
        sqlite.close();
      },
    };
  } catch (error) {
    sqlite.close();
    throw error;
  }
};
