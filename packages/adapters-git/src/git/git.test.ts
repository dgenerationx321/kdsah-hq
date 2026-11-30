import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { defaultBranch, originUrl, repoRoot } from "./read.js";
import { GitCommandError, redactUrlCredentials, runGit } from "./run.js";

// .native expands Windows 8.3 short names (RUNNER~1), which git never prints.
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "kdsah-hq-git-")));
afterAll(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

let n = 0;
const newRepo = async (name = "repo"): Promise<string> => {
  n += 1;
  const dir = join(base, `${String(n)} ${name}`);
  mkdirSync(dir, { recursive: true });
  await runGit(["init", "--initial-branch", "trunk"], { cwd: dir });
  return dir;
};

describe("git read helpers", () => {
  it("find the repository root from a subfolder, in a path with spaces", async () => {
    const repo = await newRepo("with spaces");
    const sub = join(repo, "a", "b");
    mkdirSync(sub, { recursive: true });
    expect(await repoRoot(sub)).toBe(resolve(repo));
  });

  it("explain plainly when a folder is not a repository", async () => {
    const dir = join(base, "plain");
    mkdirSync(dir, { recursive: true });
    const error = (await repoRoot(dir).catch((e: unknown) => e)) as HqError;
    expect(error.code).toBe("VALIDATION_FAILED");
    expect(error.fix).toMatch(/git init/);
  });

  it("read origin, or undefined when there is none", async () => {
    const repo = await newRepo();
    expect(await originUrl(repo)).toBeUndefined();
    await runGit(["remote", "add", "origin", "git@github.com:kumar/shopkart.git"], { cwd: repo });
    expect(await originUrl(repo)).toBe("git@github.com:kumar/shopkart.git");
  });

  it("read the default branch: origin HEAD, else the current branch", async () => {
    const repo = await newRepo();
    expect(await defaultBranch(repo)).toBe("trunk");
    await runGit(["remote", "add", "origin", "https://example.com/x.git"], { cwd: repo });
    await runGit(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], {
      cwd: repo,
    });
    expect(await defaultBranch(repo)).toBe("main");
  });
});

describe("runGit", () => {
  it("fails with GIT_FAILED and redacts credentials in the message", async () => {
    const repo = await newRepo();
    const error: unknown = await runGit(["fetch", "https://user:s3cret-token@127.0.0.1:1/x.git"], {
      cwd: repo,
      timeoutMs: 20_000,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitCommandError);
    expect((error as HqError).code).toBe("GIT_FAILED");
    expect((error as HqError).message).not.toContain("s3cret-token");
    expect((error as GitCommandError).stderr).not.toContain("s3cret-token");
  });

  it("ignores GIT_DIR and friends from the caller's environment", async () => {
    const repo = await newRepo();
    const previous = process.env.GIT_DIR;
    process.env.GIT_DIR = join(base, "does-not-exist");
    try {
      expect(await repoRoot(repo)).toBe(resolve(repo));
    } finally {
      if (previous === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previous;
    }
  });

  it("redacts user:password@ in any URL", () => {
    expect(redactUrlCredentials("fatal: https://a:b@host/x and ssh://k@h/y")).toBe(
      "fatal: https://***@host/x and ssh://***@h/y",
    );
  });
});
