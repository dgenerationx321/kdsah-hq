import type Database from "better-sqlite3";
import { and, asc, eq, gt, inArray, type SQL } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { EventRow, EventStorage, NewEventRow, SnapshotRow } from "@kdsah-hq/shared";
import { withSqliteErrors } from "./errors.js";
import { events, snapshots } from "./schema.js";

/**
 * `EventStorage` over SQLite. Rows are returned as stored; the event store validates them with
 * `fromEventRow`, so the casts below only restate the column types.
 */
export const createSqliteEventStorage = (
  sqlite: Database.Database,
  db: BetterSQLite3Database,
): EventStorage => ({
  transaction(fn) {
    // better-sqlite3 transactions nest through savepoints; errors from `fn` pass through unchanged.
    return withSqliteErrors("running a transaction", () => sqlite.transaction(fn)());
  },

  insertEvents(rows: readonly NewEventRow[]) {
    return withSqliteErrors("saving events", () =>
      rows.map((row): EventRow => {
        const { id } = db.insert(events).values(row).returning({ id: events.id }).get();
        return { ...row, id };
      }),
    );
  },

  readSince(afterId, filter, limit) {
    if (filter.types?.length === 0) return [];
    const conditions: SQL[] = [gt(events.id, afterId)];
    if (filter.types !== undefined) conditions.push(inArray(events.type, filter.types));
    if (filter.taskId !== undefined) conditions.push(eq(events.taskId, filter.taskId));
    return withSqliteErrors("reading events", () =>
      db
        .select()
        .from(events)
        .where(and(...conditions))
        .orderBy(asc(events.id))
        .limit(limit)
        .all(),
    ) as EventRow[];
  },

  getSnapshot(projection) {
    return withSqliteErrors("reading a snapshot", () =>
      db.select().from(snapshots).where(eq(snapshots.projection, projection)).get(),
    );
  },

  putSnapshot(row: SnapshotRow) {
    withSqliteErrors("saving a snapshot", () => {
      db.insert(snapshots)
        .values(row)
        .onConflictDoUpdate({
          target: snapshots.projection,
          set: { lastEventId: row.lastEventId, version: row.version, state: row.state, at: row.at },
        })
        .run();
    });
  },
});
