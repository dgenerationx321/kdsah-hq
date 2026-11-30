import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runGit } from "../git/run.js";

export {
  createLocalBareGitProvider,
  type LocalBareGitProviderOptions,
} from "../local/local-bare-provider.js";

/** Commit identity for test repos, passed per command so no global git config is touched. */
export const TEST_IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

/**
 * A bare repository to act as the remote (§2.8 "local bare git remote"), with one initial commit
 * (README) on `defaultBranch`.
 */
export const createBareRemote = async (input: {
  dir: string;
  defaultBranch?: string;
}): Promise<string> => {
  const branch = input.defaultBranch ?? "main";
  const bare = join(input.dir, "remote.git");
  const seed = join(input.dir, "seed");
  mkdirSync(seed, { recursive: true });
  await runGit(["init", "--quiet", "--bare", "--initial-branch", branch, bare], { cwd: input.dir });
  await runGit(["init", "--quiet", "--initial-branch", branch], { cwd: seed });
  writeFileSync(join(seed, "README.md"), "# Test project\n");
  await runGit(["add", "README.md"], { cwd: seed });
  await runGit([...TEST_IDENTITY, "commit", "--quiet", "-m", "Initial commit"], { cwd: seed });
  await runGit(["push", "--quiet", bare, branch], { cwd: seed });
  return bare;
};

/** A working clone of the remote. */
export const cloneRemote = async (bare: string, dir: string): Promise<string> => {
  mkdirSync(dirname(dir), { recursive: true });
  await runGit(["clone", "--quiet", "--", bare, dir], { cwd: dirname(dir) });
  return dir;
};

/** Writes a file, commits it on the current branch, and returns the commit SHA. */
export const commitFile = async (
  clone: string,
  path: string,
  content: string,
  message = `Update ${path}`,
): Promise<string> => {
  mkdirSync(dirname(join(clone, path)), { recursive: true });
  writeFileSync(join(clone, path), content);
  await runGit(["add", "--", path], { cwd: clone });
  await runGit([...TEST_IDENTITY, "commit", "--quiet", "-m", message], { cwd: clone });
  return (await runGit(["rev-parse", "HEAD"], { cwd: clone })).stdout.trim();
};
