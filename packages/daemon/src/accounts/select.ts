import type { AccountSummary } from "@kdsah-hq/shared";

/** `owner/repo` of a git URL path, lower-cased, without `.git` or slashes around it. */
export const repoPath = (path: string): string =>
  path
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\.git$/u, "")
    .toLowerCase();

/**
 * The https address agents clone and push through (they push over https with HQ's credential helper,
 * ADR 0018): an https remote as it is (without user info), or an SSH remote on the same host
 * (`git@github.com:acme/shop.git`, `ssh://git@gitlab.com/acme/shop`) as its https form. Plain http and
 * local paths: undefined (a token is never sent unencrypted). An SSH remote of a GitLab served under a
 * path prefix has no prefix in its path: such projects need their https remote.
 */
export const httpsCloneUrl = (
  remote: string | undefined,
): { host: string; path: string; url: string } | undefined => {
  if (remote === undefined) return undefined;
  const trimmed = remote.trim();
  const scp = /^(?:[^@\s/]+@)?([^:\s/]+):(?!\/)(.+)$/u.exec(trimmed);
  if (scp?.[1] !== undefined && scp[2] !== undefined && !/^[a-z]$/iu.test(scp[1])) {
    const path = scp[2].replace(/^\/+|\/+$/gu, "");
    const host = scp[1].toLowerCase();
    return { host, path: repoPath(path), url: `https://${host}/${path}` };
  }
  try {
    const url = new URL(trimmed);
    const path = url.pathname.replace(/^\/+|\/+$/gu, "");
    if (path === "") return undefined;
    if (url.protocol === "https:") {
      const host = url.host.toLowerCase();
      return { host, path: repoPath(path), url: `https://${host}/${path}` };
    }
    if (url.protocol === "ssh:" || url.protocol === "git+ssh:" || url.protocol === "ssh+git:") {
      const host = url.hostname.toLowerCase(); // an SSH port says nothing about https
      return { host, path: repoPath(path), url: `https://${host}/${path}` };
    }
    return undefined;
  } catch {
    return undefined;
  }
};

/** The host and lower-cased repo path of a remote, in its https form (see `httpsCloneUrl`). */
export const httpsRemote = (
  remote: string | undefined,
): { host: string; path: string } | undefined => {
  const clone = httpsCloneUrl(remote);
  return clone === undefined ? undefined : { host: clone.host, path: clone.path };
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
