/**
 * project.db migrations: plain SQL, applied in order, tracked in `schema_version` (ADR 0002).
 * Never edit a released migration; add a new one. `schema.test.ts` checks the Drizzle schema matches.
 */
export interface Migration {
  version: number;
  sql: string;
}

/** Migration 1: every §1.5 project.db table and index, plus `snapshots` and `schema_version`. */
const v1 = `
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, actor TEXT NOT NULL,
  agent_id TEXT, task_id TEXT, type TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX idx_events_task ON events(task_id, id);
CREATE INDEX idx_events_agent ON events(agent_id, id);
CREATE INDEX idx_events_type ON events(type, id);

CREATE TABLE agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
  cli TEXT NOT NULL, model_tier TEXT, sandbox_mode TEXT NOT NULL,
  account_id TEXT, status TEXT NOT NULL, token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL, stopped_at TEXT
);
CREATE TABLE milestones (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, position INTEGER NOT NULL,
  status TEXT NOT NULL, acceptance TEXT
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, milestone_id TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT, role TEXT NOT NULL, assignee TEXT, status TEXT NOT NULL,
  needs TEXT, files TEXT, size INTEGER DEFAULT 1,
  branch TEXT, pr_number INTEGER, rounds INTEGER DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, from_id TEXT NOT NULL,
  to_id TEXT NOT NULL, kind TEXT NOT NULL,
  body TEXT NOT NULL, at TEXT NOT NULL, delivered_at TEXT
);
CREATE TABLE action_items (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, agent_id TEXT, task_id TEXT,
  title TEXT NOT NULL, body TEXT, status TEXT NOT NULL, resolution TEXT, at TEXT NOT NULL
);
CREATE TABLE pull_requests (
  number INTEGER PRIMARY KEY, task_id TEXT, branch TEXT NOT NULL,
  state TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE gate_runs (
  id TEXT PRIMARY KEY, pr_number INTEGER NOT NULL, gate TEXT NOT NULL,
  status TEXT NOT NULL, report TEXT, at TEXT NOT NULL
);
CREATE TABLE locks (
  pattern TEXT PRIMARY KEY, task_id TEXT NOT NULL, agent_id TEXT NOT NULL, acquired_at TEXT NOT NULL
);
CREATE TABLE usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL, task_id TEXT,
  model TEXT, input_tokens INTEGER, output_tokens INTEGER,
  cache_read INTEGER, cache_write INTEGER, usd_estimate REAL, at TEXT NOT NULL
);
CREATE TABLE snapshots (
  projection TEXT PRIMARY KEY, last_event_id INTEGER NOT NULL,
  version INTEGER NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TABLE schema_version (version INTEGER NOT NULL);
`;

/**
 * Migration 2 (ADR 0008): delivered messages live only in the messages table, so thread history and
 * inbox reads query it; these indexes keep those reads off a full scan.
 */
const v2 = `
CREATE INDEX idx_messages_thread ON messages(thread_id, at);
CREATE INDEX idx_messages_inbox ON messages(to_id, delivered_at);
`;

/** Migration 3 (ADR 0089): the owner's chat with the lead reads its messages by sender and recipient. */
const v3 = `
CREATE INDEX idx_messages_pair ON messages(from_id, to_id, kind, at);
`;

export const PROJECT_DB_MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: v1 },
  { version: 2, sql: v2 },
  { version: 3, sql: v3 },
];
