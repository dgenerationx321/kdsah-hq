import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HqError, hqErrorFromZod, type AccountSummary } from "@kdsah-hq/shared";
import type { AccountRepository } from "../../accounts/repository.js";
import { identifyAgent } from "../../agents/identify.js";
import type { ProjectRegistry } from "../../projects/registry.js";
import { bearerToken } from "../auth.js";

const CredentialRequestSchema = z.strictObject({
  protocol: z.enum(["https", "http"]),
  host: z.string().min(1).max(253),
  path: z.string().max(1024),
});

/** Credentials one agent may receive in a window: git asks once per command, not in a loop. */
const MAX_PER_WINDOW = 30;
const WINDOW_MS = 10 * 60_000;

/** `owner/repo` of a git URL path, lower-cased, without `.git` or slashes around it. */
const repoPath = (path: string): string =>
  path
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\.git$/u, "")
    .toLowerCase();

/**
 * The host and repo path of an HTTPS remote; undefined for SSH remotes (no helper needed) and for
 * plain-HTTP ones (a token is never sent unencrypted).
 */
export const httpsRemote = (
  remote: string | undefined,
): { host: string; path: string } | undefined => {
  if (remote === undefined) return undefined;
  try {
    const url = new URL(remote);
    if (url.protocol !== "https:") return undefined;
    return { host: url.host.toLowerCase(), path: repoPath(url.pathname) };
  } catch {
    return undefined;
  }
};

const hostOf = (baseUrl: string | undefined, fallback: string): string | undefined => {
  if (baseUrl === undefined) return fallback;
  try {
    return new URL(baseUrl).host.toLowerCase();
  } catch {
    return undefined;
  }
};

/**
 * The git account for a project's host: the project's own account first, then one for any project —
 * the newest of each, so the choice never depends on list order.
 */
const accountFor = (
  all: AccountSummary[],
  projectId: string,
  host: string,
): AccountSummary | undefined => {
  const usable = all
    .filter((a) => {
      if (a.kind !== "pat" || !a.hasSecret) return false;
      if (a.projectId !== undefined && a.projectId !== projectId) return false;
      if (a.provider === "github") return host === "github.com";
      if (a.provider === "gitlab") return host === hostOf(a.baseUrl, "gitlab.com");
      return false;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return usable.find((a) => a.projectId === projectId) ?? usable[0];
};

/**
 * `POST /agent/git-credential` (§1.11 "in Lite mode a credential helper served by HQ provides it per
 * request", ADR 0018): the agent's git asks, with the agent's own token, for the credential of a URL.
 * HQ answers only for the agent's own project remote over HTTPS and only from the keychain; any other
 * host, repo or protocol is refused, a stopped agent's token is refused by identity, every issuance is
 * recorded (`credential.issued`) and limited per agent.
 */
export const registerGitCredentialRoute = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  accounts: AccountRepository,
  now: () => number = Date.now,
): void => {
  const issued = new Map<string, number[]>();

  app.post("/agent/git-credential", { config: { auth: "agent" } }, async (request) => {
    const caller = identifyAgent(registry, bearerToken(request));
    if (caller === undefined) {
      throw new HqError("UNAUTHORIZED", "Missing, unknown or stopped agent token");
    }
    const parsed = CredentialRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod(
        "VALIDATION_FAILED",
        "The credential request is not valid",
        parsed.error,
      );
    }
    const remote = httpsRemote(registry.get(caller.projectId).remoteUrl);
    const asked = { host: parsed.data.host.toLowerCase(), path: repoPath(parsed.data.path) };
    if (
      parsed.data.protocol !== "https" ||
      remote?.host !== asked.host ||
      remote.path !== asked.path
    ) {
      throw new HqError(
        "FORBIDDEN",
        "HQ gives credentials only for this project's own repository, over HTTPS",
        { fix: "Push to the project's origin remote (an https:// URL)." },
      );
    }
    const key = `${caller.projectId}/${caller.agent.id}`;
    const recent = (issued.get(key) ?? []).filter((t) => now() - t < WINDOW_MS);
    if (recent.length >= MAX_PER_WINDOW) {
      throw new HqError("FORBIDDEN", "Too many credential requests from this agent", {
        fix: "Wait a few minutes; git needs one credential per push or fetch.",
      });
    }
    const account = accountFor(await accounts.list(), caller.projectId, remote.host);
    const secret = account === undefined ? undefined : await accounts.secretOf(account.id);
    if (account === undefined || secret === undefined) {
      throw new HqError("NOT_FOUND", `No ${remote.host} token is connected for this project`, {
        fix: "Connect a repository token for this project in Settings → Accounts.",
      });
    }
    issued.set(key, [...recent, now()]);
    caller.runtime.store.append(
      { type: "credential.issued", agentId: caller.agent.id, host: remote.host },
      { actor: "hq" },
    );
    return {
      username: account.provider === "github" ? "x-access-token" : "oauth2",
      password: secret,
    };
  });
};
