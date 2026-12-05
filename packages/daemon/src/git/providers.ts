import {
  createGithubClient,
  createGithubProvider,
  createGithubRepository,
  createGitlabClient,
  createGitlabProvider,
  createGitlabRepository,
  createRateBudget,
  type CreatedRepository,
  type CreateRepositoryInput,
  type FetchLike,
  type RateBudget,
} from "@kdsah-hq/adapters-git";
import {
  HqError,
  type AccountSummary,
  type GitProvider,
  type ProjectSummary,
} from "@kdsah-hq/shared";
import type { AccountRepository } from "../accounts/repository.js";
import { accountFor, httpsRemote } from "../accounts/select.js";

/** Where a project's repository lives, from its https remote (agents push over https, ADR 0018). */
export interface RepoLocation {
  kind: "github" | "gitlab";
  host: string;
  /** `owner/repo` (GitHub) or `group/…/project` (GitLab), as in the remote. */
  path: string;
}

export const repoLocation = (project: ProjectSummary): RepoLocation | undefined => {
  const remote = httpsRemote(project.remoteUrl);
  if (remote === undefined || project.provider === undefined) return undefined;
  return { kind: project.provider, host: remote.host, path: remote.path };
};

/** The GitLab project path inside a remote whose instance lives under a path prefix. */
const gitlabProjectPath = (path: string, baseUrl: string | undefined): string => {
  if (baseUrl === undefined) return path;
  const prefix = new URL(baseUrl).pathname.replace(/^\/+|\/+$/gu, "").toLowerCase();
  return prefix !== "" && path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : path;
};

const noAccount = (host: string): HqError =>
  new HqError("NOT_FOUND", `No ${host} token is connected for this project`, {
    fix: "Connect a repository token for this project in Settings → Accounts.",
  });

/**
 * Git providers for projects (§1.11, ADR 0020, ADR 0021). The account is looked up on every call (a
 * token connected later is picked up; the newest wins), its secret is read from the keychain per
 * request, and each account has one rate budget shared by all its projects.
 */
/** Git providers per project, and repository creation for the setup wizard (ADR 0064). */
export interface ProviderFactory {
  /** The project's provider, or undefined when it has no https remote on GitHub or GitLab. */
  forProject(projectId: string, project: ProjectSummary): GitProvider | undefined;
  /** Creates an empty repository with this GitHub or GitLab account (nothing pushed). */
  createRepository(accountId: string, input: CreateRepositoryInput): Promise<CreatedRepository>;
}

export const createProviderFactory = (deps: {
  accounts: AccountRepository;
  fetch?: FetchLike;
}): ProviderFactory => {
  const budgets = new Map<string, RateBudget>();
  const budgetOf = (account: AccountSummary): RateBudget => {
    let budget = budgets.get(account.id);
    if (budget === undefined) {
      budget = createRateBudget(100, account.provider === "gitlab" ? "GitLab" : "GitHub");
      budgets.set(account.id, budget);
    }
    return budget;
  };

  const build = (location: RepoLocation, account: AccountSummary): GitProvider => {
    const token = async (): Promise<string> => {
      const secret = await deps.accounts.secretOf(account.id);
      if (secret === undefined) throw noAccount(location.host);
      return secret;
    };
    const fetchOpt = deps.fetch === undefined ? {} : { fetch: deps.fetch };
    if (location.kind === "github") {
      const [owner = "", repo = ""] = location.path.split("/");
      return createGithubProvider({
        owner,
        repo,
        client: createGithubClient({ token, budget: budgetOf(account), ...fetchOpt }),
      });
    }
    const baseUrl = account.baseUrl ?? `https://${location.host}`;
    return createGitlabProvider({
      project: gitlabProjectPath(location.path, account.baseUrl),
      client: createGitlabClient({ token, budget: budgetOf(account), baseUrl, ...fetchOpt }),
    });
  };

  return {
    async createRepository(accountId, input) {
      const account = (await deps.accounts.list()).find((a) => a.id === accountId);
      if (
        account === undefined ||
        (account.provider !== "github" && account.provider !== "gitlab")
      ) {
        throw new HqError("NOT_FOUND", "No GitHub or GitLab account with that id", {
          fix: "Connect a GitHub or GitLab token first (Settings → Accounts, or the wizard's repo step).",
        });
      }
      const token = async (): Promise<string> => {
        const secret = await deps.accounts.secretOf(account.id);
        if (secret === undefined)
          throw noAccount(account.provider === "github" ? "GitHub" : "GitLab");
        return secret;
      };
      const fetchOpt = deps.fetch === undefined ? {} : { fetch: deps.fetch };
      if (account.provider === "github") {
        return createGithubRepository(
          createGithubClient({ token, budget: budgetOf(account), ...fetchOpt }),
          input,
        );
      }
      return createGitlabRepository(
        createGitlabClient({
          token,
          budget: budgetOf(account),
          baseUrl: account.baseUrl ?? "https://gitlab.com",
          ...fetchOpt,
        }),
        input,
      );
    },

    forProject(projectId, project) {
      const location = repoLocation(project);
      if (location === undefined) return undefined;
      if (location.kind === "github" && location.path.split("/").length !== 2) return undefined;
      let current: { accountId: string; provider: GitProvider } | undefined;
      const resolve = async (): Promise<GitProvider> => {
        // Only accounts of this provider: a GitLab client never gets a GitHub token.
        const usable = (await deps.accounts.list()).filter((x) => x.provider === location.kind);
        const account = accountFor(usable, projectId, location.host);
        if (account === undefined) throw noAccount(location.host);
        if (current?.accountId !== account.id) {
          current = { accountId: account.id, provider: build(location, account) };
        }
        return current.provider;
      };
      return lazyProvider(location.kind, resolve);
    },
  };
};

/** A provider whose real one is resolved on each call (the account may change between calls). */
const lazyProvider = (
  kind: GitProvider["kind"],
  resolve: () => Promise<GitProvider>,
): GitProvider => ({
  kind,
  checkAccess: async () => (await resolve()).checkAccess(),
  protectDefaultBranch: async () => (await resolve()).protectDefaultBranch(),
  createPullRequest: async (input) => (await resolve()).createPullRequest(input),
  listPullRequests: async (since) => (await resolve()).listPullRequests(since),
  pullRequestsForBranch: async (branch) => {
    const provider = await resolve();
    return provider.pullRequestsForBranch === undefined
      ? (await provider.listPullRequests()).filter((pr) => pr.branch === branch)
      : provider.pullRequestsForBranch(branch);
  },
  getReviews: async (n) => (await resolve()).getReviews(n),
  getChecks: async (n) => (await resolve()).getChecks(n),
  merge: async (n, expectedHead) => (await resolve()).merge(n, expectedHead),
  revert: async (n) => (await resolve()).revert(n),
  diff: async (n, head) => (await resolve()).diff(n, head),
  forUserAction: () =>
    lazyProvider(kind, async () => {
      const provider = await resolve();
      return provider.forUserAction?.() ?? provider;
    }),
});
