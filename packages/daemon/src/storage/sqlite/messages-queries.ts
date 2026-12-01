import type { ProjectDb } from "./open-project-db.js";
import { withSqliteErrors } from "./errors.js";

/**
 * Everyone who has sent or received a message in `threadId` (agent ids, `lead`, `user`, `hq`), read
 * from the messages table, which holds every message (delivered ones only live there, ADR 0008).
 * Empty if the thread does not exist.
 */
export const threadParticipants = (db: ProjectDb, threadId: string): Set<string> =>
  withSqliteErrors("reading a message thread", () => {
    const rows = db.sqlite
      .prepare("SELECT from_id AS a, to_id AS b FROM messages WHERE thread_id = ?")
      .all(threadId) as { a: string; b: string }[];
    return new Set(rows.flatMap((row) => [row.a, row.b]));
  });
