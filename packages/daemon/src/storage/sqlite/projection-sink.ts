import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type {
  AgentRow,
  Phase0Projections,
  ProjectionSink,
  PullRequestRow,
  TaskRow,
} from "@kdsah-hq/core";
import { SIZE_WEIGHT } from "@kdsah-hq/shared";
import { withSqliteErrors } from "./errors.js";
import { agents, pullRequests, tasks } from "./schema.js";

const taskValues = (row: TaskRow): typeof tasks.$inferInsert => ({
  id: row.id,
  milestoneId: row.milestoneId,
  title: row.title,
  body: row.body,
  role: row.role,
  assignee: row.assignee ?? null,
  status: row.status,
  needs: JSON.stringify(row.needs),
  files: JSON.stringify(row.files),
  size: SIZE_WEIGHT[row.size],
  branch: row.branch ?? null,
  prNumber: row.prNumber ?? null,
  rounds: row.rounds,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const agentValues = (row: AgentRow): typeof agents.$inferInsert => ({
  id: row.id,
  name: row.name,
  role: row.role,
  cli: row.cli,
  modelTier: row.modelTier ?? null,
  sandboxMode: row.sandboxMode,
  accountId: row.accountId ?? null,
  status: row.status,
  tokenHash: row.tokenHash,
  createdAt: row.createdAt,
  stoppedAt: row.stoppedAt ?? null,
});

const pullRequestValues = (row: PullRequestRow): typeof pullRequests.$inferInsert => ({
  number: row.number,
  taskId: row.taskId ?? null,
  branch: row.branch,
  state: row.state,
  updatedAt: row.updatedAt,
});

/**
 * Writes the Phase 0 projections through to their §1.5 tables. Called by the projection engine
 * inside the append transaction, so a table never disagrees with the event log.
 */
export const createSqliteProjectionSink = (
  db: BetterSQLite3Database,
): ProjectionSink<Phase0Projections> => ({
  tasks: {
    write: ({ upserts, deletes }) => {
      withSqliteErrors("updating the tasks table", () => {
        for (const row of upserts) {
          const values = taskValues(row);
          db.insert(tasks)
            .values(values)
            .onConflictDoUpdate({ target: tasks.id, set: values })
            .run();
        }
        for (const id of deletes) db.delete(tasks).where(eq(tasks.id, id)).run();
      });
    },
    replaceAll: (rows) => {
      withSqliteErrors("rewriting the tasks table", () => {
        db.delete(tasks).run();
        for (const row of rows) db.insert(tasks).values(taskValues(row)).run();
      });
    },
  },
  agents: {
    write: ({ upserts, deletes }) => {
      withSqliteErrors("updating the agents table", () => {
        for (const row of upserts) {
          const values = agentValues(row);
          db.insert(agents)
            .values(values)
            .onConflictDoUpdate({ target: agents.id, set: values })
            .run();
        }
        for (const id of deletes) db.delete(agents).where(eq(agents.id, id)).run();
      });
    },
    replaceAll: (rows) => {
      withSqliteErrors("rewriting the agents table", () => {
        db.delete(agents).run();
        for (const row of rows) db.insert(agents).values(agentValues(row)).run();
      });
    },
  },
  pullRequests: {
    write: ({ upserts, deletes }) => {
      withSqliteErrors("updating the pull_requests table", () => {
        for (const row of upserts) {
          const values = pullRequestValues(row);
          db.insert(pullRequests)
            .values(values)
            .onConflictDoUpdate({ target: pullRequests.number, set: values })
            .run();
        }
        for (const key of deletes) {
          db.delete(pullRequests)
            .where(eq(pullRequests.number, Number(key)))
            .run();
        }
      });
    },
    replaceAll: (rows) => {
      withSqliteErrors("rewriting the pull_requests table", () => {
        db.delete(pullRequests).run();
        for (const row of rows) db.insert(pullRequests).values(pullRequestValues(row)).run();
      });
    },
  },
});
