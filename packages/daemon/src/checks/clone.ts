import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { runGit } from "@kdsah-hq/adapters-git";
import { HqError } from "@kdsah-hq/shared";

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

/**
 * Puts the project's checks clone at exactly the PR's head commit (ADR 0029 §1). The commit is fetched by
 * id from the author agent's workspace — a local path, so no credentials or network — and checked out
 * detached; anything a previous run left is removed (dependency folders are kept as a cache).
 */
export const prepareChecksClone = async (input: {
  dir: string;
  /** The author agent's workspace, which pushed the commit. */
  source: string;
  headSha: string;
}): Promise<void> => {
  const { dir, source, headSha } = input;
  if (!SHA.test(headSha)) {
    throw new HqError("VALIDATION_FAILED", `"${headSha}" is not a commit id`);
  }
  if (!existsSync(join(source, ".git"))) {
    throw new HqError(
      "NOT_FOUND",
      "The author's workspace is gone, so its PR could not be fetched",
      {
        fix: "Restart the agent, or let its next push run the checks again.",
      },
    );
  }
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await runGit(["init", "--quiet", dir], { cwd: dir });
  }
  try {
    await runGit(["fetch", "--quiet", "--no-tags", source, headSha], {
      cwd: dir,
      timeoutMs: 300_000,
    });
  } catch {
    // A git that will not hand out a commit by id: take the branches and look for it there.
    await runGit(["fetch", "--quiet", "--no-tags", source, "+refs/heads/*:refs/author/*"], {
      cwd: dir,
      timeoutMs: 300_000,
    });
  }
  try {
    await runGit(["cat-file", "-e", `${headSha}^{commit}`], { cwd: dir });
  } catch {
    throw new HqError("NOT_FOUND", `The author's workspace does not have the PR head ${headSha}`);
  }
  await runGit(
    ["-c", "advice.detachedHead=false", "checkout", "--quiet", "--force", "--detach", headSha],
    {
      cwd: dir,
    },
  );
  await runGit(["clean", "-ffdxq", "-e", "node_modules"], { cwd: dir });
};
