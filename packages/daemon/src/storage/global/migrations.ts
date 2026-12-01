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

/**
 * Migration 3 (ADR 0010): self-hosted GitLab accounts keep their base URL, and a git token can belong
 * to one project (§1.4 "per project (fine-grained) or one global token").
 */
const v3 = `
ALTER TABLE accounts ADD COLUMN base_url TEXT;
ALTER TABLE accounts ADD COLUMN project_id TEXT;
`;

/**
 * Migration 4 (ADR 0011): passkeys that approve decisions. Public keys only — nothing here is secret;
 * the private key never leaves the user's device.
 */
const v4 = `
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
`;

export const GLOBAL_DB_MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: v1 },
  { version: 2, sql: v2 },
  { version: 3, sql: v3 },
  { version: 4, sql: v4 },
];
