import type { AgentCli } from "@kdsah-hq/shared";

/**
 * The base layer of every agent's allowlist (§1.7): the AI provider endpoint for its CLI, the git
 * host, and the package registries. HQ sets it; the stack, role, project and grant layers (P1-10)
 * add to it. A domain also covers its subdomains.
 */
const PROVIDER: Readonly<Record<AgentCli, readonly string[]>> = {
  "claude-code": ["anthropic.com", "claude.ai"],
  codex: ["openai.com", "chatgpt.com"],
};

const REGISTRIES = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
];

const GIT_HOSTS: Readonly<Record<string, readonly string[]>> = {
  "github.com": ["github.com", "githubusercontent.com"],
  "gitlab.com": ["gitlab.com"],
};

/** The host of a git remote URL (`https://…`, `ssh://…`, `git@host:owner/repo`), if any. */
export const gitHostOf = (remoteUrl: string | undefined): string | undefined => {
  if (remoteUrl === undefined) return undefined;
  const scp = /^[^@/]+@([^:/]+):/.exec(remoteUrl);
  if (scp?.[1] !== undefined) return scp[1].toLowerCase();
  try {
    const host = new URL(remoteUrl).hostname.toLowerCase();
    return host === "" ? undefined : host;
  } catch {
    return undefined;
  }
};

export const baseAllowlist = (cli: AgentCli, remoteUrl?: string): string[] => {
  const host = gitHostOf(remoteUrl);
  const git = host === undefined ? [] : (GIT_HOSTS[host] ?? [host]);
  return [...new Set([...PROVIDER[cli], ...git, ...REGISTRIES])];
};
