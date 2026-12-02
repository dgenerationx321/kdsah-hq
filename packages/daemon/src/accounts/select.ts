import type { AccountSummary } from "@kdsah-hq/shared";

/** `owner/repo` of a git URL path, lower-cased, without `.git` or slashes around it. */
export const repoPath = (path: string): string =>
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

export const hostOf = (baseUrl: string | undefined, fallback: string): string | undefined => {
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
export const accountFor = (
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
