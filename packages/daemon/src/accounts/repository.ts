import {
  HqError,
  SECRETLESS_KINDS,
  type AccountKind,
  type AccountProvider,
  type AccountSummary,
  type Clock,
  type ConnectAccount,
  type SecretRef,
  type SecretStore,
} from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { GlobalDb } from "../storage/global/open-global-db.js";
import { accounts } from "../storage/global/schema.js";
import { withSqliteErrors } from "../storage/sqlite/errors.js";

/** Where an account's secret lives in the keychain: never the secret itself (§1.5 `secret_ref`). */
const secretRefOf = (accountId: string): SecretRef => `account:${accountId}` as SecretRef;

type AccountRow = typeof accounts.$inferSelect;

const summary = (row: AccountRow, hasSecret: boolean): AccountSummary => ({
  id: row.id,
  provider: row.provider as AccountProvider,
  kind: row.kind as AccountKind,
  label: row.label,
  hasSecret,
  ...(row.baseUrl === null ? {} : { baseUrl: row.baseUrl }),
  ...(row.projectId === null ? {} : { projectId: row.projectId }),
  createdAt: row.createdAt,
});

export interface AccountRepository {
  /** Connects an account: the secret goes to the keychain first, then its metadata to global.db. */
  connect(body: ConnectAccount): Promise<AccountSummary>;
  list(): Promise<AccountSummary[]>;
  /** Each account's kind, from global.db only (no keychain access). */
  kinds(): Record<string, AccountKind>;
  /** AI accounts and the CLI they serve (Anthropic: Claude Code, OpenAI: Codex), for hiring. */
  aiAccounts(): { id: string; cli: "claude-code" | "codex" }[];
  /** True if an account with this id exists. */
  exists(accountId: string): boolean;
  /**
   * The newest machine-wide account of a provider with its secret stored (global.db only, no keychain read): the
   * one HQ uses when one is enough (the Telegram bot, ADR 0063).
   */
  latestWithSecret(provider: AccountProvider): string | undefined;
  /** HQ-internal: an account's secret (credential helper, provider calls). Never for the UI. */
  secretOf(accountId: string): Promise<string | undefined>;
}

/**
 * Accounts (§1.5 `accounts`, §1.6 accounts and auth, §2.3 `POST /api/accounts`). Metadata in global.db,
 * secrets only in the `SecretStore`; a summary says whether a secret is stored, never what it is.
 */
export const createAccountRepository = (deps: {
  globalDb: GlobalDb;
  secrets: SecretStore;
  clock: Clock;
}): AccountRepository => {
  const { globalDb, secrets, clock } = deps;
  const rows = (): AccountRow[] =>
    withSqliteErrors("reading accounts", () => globalDb.db.select().from(accounts).all());

  return {
    async connect(body) {
      const id = newOpaqueId("acct");
      const needsSecret = !SECRETLESS_KINDS.includes(body.kind);
      if (needsSecret && body.secret === undefined) {
        throw new HqError("VALIDATION_FAILED", `A ${body.kind} account needs its secret`);
      }
      const ref = needsSecret ? secretRefOf(id) : undefined;
      if (ref !== undefined && body.secret !== undefined) await secrets.put(ref, body.secret);
      const row: AccountRow = {
        id,
        provider: body.provider,
        kind: body.kind,
        label: body.label,
        secretRef: ref ?? null,
        createdAt: clock.now().toISOString(),
        baseUrl: body.baseUrl ?? null,
        projectId: body.projectId ?? null,
      };
      try {
        withSqliteErrors("saving the account", () =>
          globalDb.db.insert(accounts).values(row).run(),
        );
      } catch (error) {
        // Never leave a secret behind for an account that does not exist.
        if (ref !== undefined) await secrets.delete(ref).catch(() => undefined);
        throw error;
      }
      return summary(row, ref !== undefined);
    },

    async list() {
      return Promise.all(
        rows().map(async (row) =>
          summary(row, row.secretRef !== null && (await secrets.has(row.secretRef as SecretRef))),
        ),
      );
    },

    aiAccounts() {
      const out: { id: string; cli: "claude-code" | "codex" }[] = [];
      // An API-key account without its key cannot serve an agent; subscriptions sign in themselves.
      for (const row of rows().filter((r) => r.kind !== "api_key" || r.secretRef !== null)) {
        if (row.provider === "anthropic") out.push({ id: row.id, cli: "claude-code" });
        if (row.provider === "openai") out.push({ id: row.id, cli: "codex" });
      }
      return out;
    },
    kinds() {
      const out: Record<string, AccountKind> = {};
      for (const row of rows()) out[row.id] = row.kind as AccountKind;
      return out;
    },

    exists: (accountId) => rows().some((r) => r.id === accountId),

    latestWithSecret: (provider) =>
      rows()
        // Machine-wide accounts only: one connected for a single project never serves every project.
        .filter((r) => r.provider === provider && r.secretRef !== null && r.projectId === null)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : -1))[0]?.id,

    async secretOf(accountId) {
      const row = rows().find((r) => r.id === accountId);
      if (row === undefined) throw new HqError("NOT_FOUND", `Account ${accountId} does not exist`);
      return row.secretRef === null ? undefined : secrets.get(row.secretRef as SecretRef);
    },
  };
};
