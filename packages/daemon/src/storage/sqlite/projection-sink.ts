import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type {
  ActionRow,
  AgentRow,
  HqProjections,
  MessageRow,
  ProjectionSink,
  PullRequestRow,
  TaskRow,
} from "@kdsah-hq/core";
import { SIZE_WEIGHT } from "@kdsah-hq/shared";
import { withSqliteErrors } from "./errors.js";
import { actionItems, agents, messages, pullRequests, tasks } from "./schema.js";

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

const actionValues = (row: ActionRow): typeof actionItems.$inferInsert => ({
  id: row.id,
  kind: row.kind,
  agentId: row.agentId ?? null,
  taskId: row.taskId ?? null,
  title: row.title,
  body: row.body ?? null,
  status: row.status,
  resolution: row.resolution ?? null,
  at: row.resolvedAt ?? row.createdAt,
});

const messageValues = (row: MessageRow): typeof messages.$inferInsert => ({
  id: row.id,
  threadId: row.threadId,
  fromId: row.fromId,
  toId: row.toId,
  kind: row.kind,
  body: row.body,
  at: row.at,
  deliveredAt: row.deliveredAt ?? null,
});

/**
 * Writes the projections that have a §1.5 table through to it (access requests and grants live in
 * snapshots and memory only; ADR 0007). Called by the projection engine
 * inside the append transaction, so a table never disagrees with the event log.
 */
export const createSqliteProjectionSink = (
  db: BetterSQLite3Database,
): ProjectionSink<HqProjections> => ({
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
  actions: {
    write: ({ upserts, deletes }) => {
      withSqliteErrors("updating the action_items table", () => {
        for (const row of upserts) {
          const values = actionValues(row);
          db.insert(actionItems)
            .values(values)
            .onConflictDoUpdate({ target: actionItems.id, set: values })
            .run();
        }
        for (const id of deletes) db.delete(actionItems).where(eq(actionItems.id, id)).run();
      });
    },
    replaceAll: (rows) => {
      withSqliteErrors("rewriting the action_items table", () => {
        db.delete(actionItems).run();
        for (const row of rows) db.insert(actionItems).values(actionValues(row)).run();
      });
    },
  },
  messages: {
    write: ({ upserts, deletes }) => {
      withSqliteErrors("updating the messages table", () => {
        for (const row of upserts) {
          const values = messageValues(row);
          db.insert(messages)
            .values(values)
            .onConflictDoUpdate({ target: messages.id, set: values })
            .run();
        }
        for (const id of deletes) db.delete(messages).where(eq(messages.id, id)).run();
      });
    },
    replaceAll: (rows) => {
      withSqliteErrors("rewriting the messages table", () => {
        db.delete(messages).run();
        for (const row of rows) db.insert(messages).values(messageValues(row)).run();
      });
    },
  },
});
