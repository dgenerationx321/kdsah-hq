import {
  fromEventRow,
  type EventRow,
  type MessageHistoryRow,
  type StoredEvent,
} from "@kdsah-hq/shared";
import { withSqliteErrors } from "./errors.js";
import type { ProjectDb } from "./open-project-db.js";

/**
 * Events before `before` (all when undefined), newest first, at most `limit` (ADR 0045: the Timeline
 * pages back through the log; the snapshot carries projections, not history).
 */
export const eventsBefore = (
  db: ProjectDb,
  before: number | undefined,
  limit: number,
): { events: StoredEvent[]; nextBefore: number | null } =>
  withSqliteErrors("reading events", () => {
    const rows = db.sqlite
      .prepare(
        `SELECT id, at, actor, agent_id AS agentId, task_id AS taskId, type, payload FROM events
         WHERE id < ? ORDER BY id DESC LIMIT ?`,
      )
      .all(before ?? Number.MAX_SAFE_INTEGER, limit + 1) as EventRow[];
    const page = rows.slice(0, limit);
    return {
      events: page.map(fromEventRow),
      nextBefore: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  });

/**
 * The message history (ADR 0008, ADR 0045), newest first: every message in the table, optionally only
 * those an agent (or `lead`, `user`) sent or received, or one thread's. `before` is the row cursor a
 * previous page returned.
 */
export const messagesBefore = (
  db: ProjectDb,
  query: { agent?: string; thread?: string; before?: number; limit: number },
): { messages: MessageHistoryRow[]; nextBefore: number | null } =>
  withSqliteErrors("reading messages", () => {
    const where = ["rowid < ?"];
    const params: (string | number)[] = [query.before ?? Number.MAX_SAFE_INTEGER];
    if (query.agent !== undefined) {
      where.push("(from_id = ? OR to_id = ?)");
      params.push(query.agent, query.agent);
    }
    if (query.thread !== undefined) {
      where.push("thread_id = ?");
      params.push(query.thread);
    }
    const rows = db.sqlite
      .prepare(
        `SELECT rowid AS cursor, id, thread_id AS threadId, from_id AS fromId, to_id AS toId, kind, body,
           at, delivered_at AS deliveredAt
         FROM messages WHERE ${where.join(" AND ")} ORDER BY rowid DESC LIMIT ?`,
      )
      .all(...params, query.limit + 1) as (Omit<MessageHistoryRow, "deliveredAt"> & {
      cursor: number;
      deliveredAt: string | null;
    })[];
    const page = rows.slice(0, query.limit);
    return {
      messages: page.map((row): MessageHistoryRow => ({
        id: row.id,
        threadId: row.threadId,
        fromId: row.fromId,
        toId: row.toId,
        kind: row.kind,
        body: row.body,
        at: row.at,
        ...(row.deliveredAt === null ? {} : { deliveredAt: row.deliveredAt }),
      })),
      nextBefore: rows.length > query.limit ? (page.at(-1)?.cursor ?? null) : null,
    };
  });
