export const PACKAGE_NAME = "@kdsah-hq/adapters-git";

export { defaultBranch, originUrl, repoRoot } from "./git/read.js";
export { gitAuthEnv, NO_CREDENTIAL_HELPER, noCredentialHelper, type GitAuth } from "./git/auth.js";
export {
  createGithubRepository,
  type CreatedRepository,
  type CreateRepositoryInput,
} from "./github/admin.js";
export { createGitlabRepository } from "./gitlab/admin.js";
export {
  GitCommandError,
  redactUrlCredentials,
  readGitBlob,
  runGit,
  type GitResult,
  type RunGitOptions,
} from "./git/run.js";
export { HookConfigSchema, type HookConfig } from "./hooks/config.js";
export { agentIdentity, gitHookRunner, HOOK_NAMES, installGitHooks } from "./hooks/install.js";
export {
  addedLines,
  ALLOW_SECRET_MARKER,
  checkPush,
  parseBranch,
  parsePushLines,
  scanSecrets,
  secretFile,
  type BranchCheck,
  type PushLine,
} from "./hooks/policy.js";
export {
  createGithubClient,
  createRateBudget,
  type FetchLike,
  type GithubClient,
  type GithubClientOptions,
  type RateBudget,
} from "./github/client.js";
export { createGithubProvider } from "./github/provider.js";
export {
  createGitlabClient,
  gitlabApiBase,
  type GitlabClient,
  type GitlabClientOptions,
} from "./gitlab/client.js";
export { createGitlabProvider } from "./gitlab/provider.js";
