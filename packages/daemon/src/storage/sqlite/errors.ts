import Database from "better-sqlite3";
import { HqError } from "@kdsah-hq/shared";

const PLAIN: Readonly<Record<string, { message: string; fix?: string }>> = {
  SQLITE_BUSY: {
    message: "The project database is busy (another process is writing to it)",
    fix: "Make sure only one KDSah-HQ daemon is running: npx kdsah-hq stop, then start again.",
  },
  SQLITE_FULL: {
    message: "The disk is full, so the project database cannot be written",
    fix: "Free some disk space and try again.",
  },
  SQLITE_CORRUPT: {
    message: "The project database file is damaged",
    fix: "Restore ~/.kdsah-hq/projects/<id>/project.db from a backup.",
  },
  SQLITE_READONLY: {
    message: "The project database is read-only",
    fix: "Check the file permissions of ~/.kdsah-hq/projects/<id>/project.db.",
  },
};

/**
 * Wraps SQLite errors at the adapter boundary so core never sees driver error shapes (§2.8).
 * Anything that is not a SQLite error (for example an HqError thrown by a guard inside a
 * transaction) passes through unchanged.
 */
export const wrapSqliteError = (error: unknown, action: string): unknown => {
  if (!(error instanceof Database.SqliteError)) return error;
  const known = PLAIN[error.code] ?? PLAIN[error.code.split("_").slice(0, 2).join("_")];
  return new HqError(
    "STORAGE_FAILED",
    `${known?.message ?? "The project database failed"} while ${action} (${error.code})`,
    { cause: error, ...(known?.fix === undefined ? {} : { fix: known.fix }) },
  );
};

/** Runs `fn`, converting SQLite errors into `HqError('STORAGE_FAILED')`. */
export const withSqliteErrors = <T>(action: string, fn: () => T): T => {
  try {
    return fn();
  } catch (error) {
    throw wrapSqliteError(error, action);
  }
};
