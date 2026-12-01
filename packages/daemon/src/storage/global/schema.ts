import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Drizzle definitions for global.db (§1.5); `migrations.ts` creates them, a test checks drift. */

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    repoRoot: text("repo_root").notNull(),
    remoteUrl: text("remote_url"),
    provider: text("provider", { enum: ["github", "gitlab"] }),
    status: text("status").notNull().default("active"),
    priority: integer("priority").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("idx_projects_repo_root").on(t.repoRoot)],
);

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  /** anthropic | openai | github | gitlab | telegram */
  provider: text("provider").notNull(),
  /** subscription | api_key | oauth | pat | bot_token */
  kind: text("kind").notNull(),
  label: text("label").notNull(),
  /** Pointer to the OS keychain / sbx secret, never the secret (§1.5). */
  secretRef: text("secret_ref"),
  createdAt: text("created_at").notNull(),
  /** Self-hosted GitLab only (ADR 0010). */
  baseUrl: text("base_url"),
  /** A git token for one project; absent for accounts every project may use. */
  projectId: text("project_id"),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const globalSchemaVersion = sqliteTable("schema_version", {
  version: integer("version").notNull(),
});

/** Passkeys that approve decisions (ADR 0011): public keys only. */
export const passkeys = sqliteTable("passkeys", {
  id: text("id").primaryKey(),
  credentialId: text("credential_id").notNull().unique(),
  /** base64url of the COSE public key. */
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull(),
  /** JSON list of transports the authenticator reported. */
  transports: text("transports"),
  name: text("name").notNull(),
  createdAt: text("created_at").notNull(),
  lastUsedAt: text("last_used_at"),
});

export const GLOBAL_DB_TABLES = [
  projects,
  accounts,
  settings,
  globalSchemaVersion,
  passkeys,
] as const;
