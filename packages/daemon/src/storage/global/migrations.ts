import type { Migration } from "../sqlite/migrations.js";

/** global.db migration 1: the §1.5 tables. Never edit a released migration; add a new one. */
const v1 = `
CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, repo_root TEXT NOT NULL,
  remote_url TEXT, provider TEXT CHECK (provider IN ('github','gitlab')),
  status TEXT NOT NULL DEFAULT 'active', priority INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  secret_ref TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE schema_version (version INTEGER NOT NULL);
`;

/** Migration 2: one project per folder, enforced by the database too (review of PR #8). */
const v2 = `CREATE UNIQUE INDEX idx_projects_repo_root ON projects(repo_root);`;

export const GLOBAL_DB_MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: v1 },
  { version: 2, sql: v2 },
];
