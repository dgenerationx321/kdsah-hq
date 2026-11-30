export const PACKAGE_NAME = "@kdsah-hq/adapters-git";

export { defaultBranch, originUrl, repoRoot } from "./git/read.js";
export {
  GitCommandError,
  redactUrlCredentials,
  runGit,
  type GitResult,
  type RunGitOptions,
} from "./git/run.js";
