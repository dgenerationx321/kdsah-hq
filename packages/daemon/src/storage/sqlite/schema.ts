import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Drizzle definitions for project.db (§1.5 + ADR 0002). The SQL in `migrations.ts` creates these
 * tables; `schema.test.ts` fails if the two drift apart.
 */

export const events = sqliteTable(
  "events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    actor: text("actor").notNull(),
    agentId: text("agent_id"),
    taskId: text("task_id"),
    type: text("type").notNull(),
    payload: text("payload").notNull(),
  },
  (t) => [
    index("idx_events_task").on(t.taskId, t.id),
    index("idx_events_agent").on(t.agentId, t.id),
    index("idx_events_type").on(t.type, t.id),
  ],
);

export const agents = sqliteTable("agents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  role: text("role").notNull(),
  cli: text("cli").notNull(),
  modelTier: text("model_tier"),
  sandboxMode: text("sandbox_mode").notNull(),
  accountId: text("account_id"),
  status: text("status").notNull(),
  tokenHash: text("token_hash").notNull(),
  createdAt: text("created_at").notNull(),
  stoppedAt: text("stopped_at"),
});

export const milestones = sqliteTable("milestones", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  position: integer("position").notNull(),
  status: text("status").notNull(),
  acceptance: text("acceptance"),
});

export const tasks = sqliteTable("tasks", {
  id: text("id").primaryKey(),
  milestoneId: text("milestone_id").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  role: text("role").notNull(),
  assignee: text("assignee"),
  status: text("status").notNull(),
  needs: text("needs"),
  files: text("files"),
  size: integer("size").default(1),
  branch: text("branch"),
  prNumber: integer("pr_number"),
  rounds: integer("rounds").default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  threadId: text("thread_id").notNull(),
  fromId: text("from_id").notNull(),
  toId: text("to_id").notNull(),
  kind: text("kind").notNull(),
  body: text("body").notNull(),
  at: text("at").notNull(),
  deliveredAt: text("delivered_at"),
});

export const actionItems = sqliteTable("action_items", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  agentId: text("agent_id"),
  taskId: text("task_id"),
  title: text("title").notNull(),
  body: text("body"),
  status: text("status").notNull(),
  resolution: text("resolution"),
  at: text("at").notNull(),
});

export const pullRequests = sqliteTable("pull_requests", {
  number: integer("number").primaryKey(),
  taskId: text("task_id"),
  branch: text("branch").notNull(),
  state: text("state").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const gateRuns = sqliteTable("gate_runs", {
  id: text("id").primaryKey(),
  prNumber: integer("pr_number").notNull(),
  gate: text("gate").notNull(),
  status: text("status").notNull(),
  report: text("report"),
  at: text("at").notNull(),
});

export const locks = sqliteTable("locks", {
  pattern: text("pattern").primaryKey(),
  taskId: text("task_id").notNull(),
  agentId: text("agent_id").notNull(),
  acquiredAt: text("acquired_at").notNull(),
});

export const usage = sqliteTable("usage", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  agentId: text("agent_id").notNull(),
  taskId: text("task_id"),
  model: text("model"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  cacheRead: integer("cache_read"),
  cacheWrite: integer("cache_write"),
  usdEstimate: real("usd_estimate"),
  at: text("at").notNull(),
});

export const snapshots = sqliteTable("snapshots", {
  projection: text("projection").primaryKey(),
  lastEventId: integer("last_event_id").notNull(),
  version: integer("version").notNull(),
  state: text("state").notNull(),
  at: text("at").notNull(),
});

export const schemaVersion = sqliteTable("schema_version", {
  version: integer("version").notNull(),
});

export const PROJECT_DB_TABLES = [
  events,
  agents,
  milestones,
  tasks,
  messages,
  actionItems,
  pullRequests,
  gateRuns,
  locks,
  usage,
  snapshots,
  schemaVersion,
] as const;
