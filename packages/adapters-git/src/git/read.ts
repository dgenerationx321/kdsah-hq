import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { HqError } from "@kdsah-hq/shared";
import { GitCommandError, runGit } from "./run.js";

/** The top folder of the git repository containing `path` (§1.11 "run inside an existing repo"). */
export const repoRoot = async (path: string): Promise<string> => {
  if (!existsSync(path)) {
    throw new HqError("VALIDATION_FAILED", `The folder ${path} does not exist`, {
      fix: "Check the path and try again.",
    });
  }
  try {
    const { stdout } = await runGit(["rev-parse", "--show-toplevel"], { cwd: path });
    return resolve(stdout.trim());
  } catch (error) {
    // Only "not a repository" means git init helps; anything else (git missing, timeout) is reported as is.
    if (error instanceof GitCommandError && /not a git repository/i.test(error.stderr)) {
      throw new HqError("VALIDATION_FAILED", `${path} is not inside a git repository`, {
        cause: error,
        fix: "Run KDSah-HQ inside your project's git folder, or create one with: git init",
      });
    }
    throw error;
  }
};

/** The `origin` remote URL, or undefined when the repo has no `origin` yet. */
export const originUrl = async (root: string): Promise<string | undefined> => {
  try {
    const { stdout } = await runGit(["remote", "get-url", "origin"], { cwd: root });
    const url = stdout.trim();
    return url === "" ? undefined : url;
  } catch (error) {
    if (error instanceof GitCommandError && /no such remote/i.test(error.stderr)) return undefined;
    throw error;
  }
};

const tryRef = async (root: string, args: string[]): Promise<string | undefined> => {
  try {
    const value = (await runGit(args, { cwd: root })).stdout.trim();
    return value === "" ? undefined : value;
  } catch {
    return undefined;
  }
};

/** The default branch: origin's HEAD if known, else the current branch, else `main`. */
export const defaultBranch = async (root: string): Promise<string> => {
  const remoteHead = await tryRef(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (remoteHead !== undefined) return remoteHead.replace(/^origin\//, "");
  return (await tryRef(root, ["symbolic-ref", "--short", "HEAD"])) ?? "main";
};
