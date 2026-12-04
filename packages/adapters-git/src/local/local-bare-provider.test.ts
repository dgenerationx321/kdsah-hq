import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { runGit } from "../git/run.js";
import {
  cloneRemote,
  commitFile,
  createBareRemote,
  createLocalBareGitProvider,
} from "../testing/index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A bare remote, a working clone, and a provider over the remote; folder names contain spaces. */
const setup = async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "kdsah hq local ")));
  dirs.push(dir);
  const bare = await createBareRemote({ dir });
  const clone = await cloneRemote(bare, join(dir, "work tree"));
  const provider = createLocalBareGitProvider({ bare });
  const git = (args: string[]) => runGit(args, { cwd: clone });
  const pushBranch = async (branch: string, file = "src/hello.txt", content = "hello\n") => {
    await git(["checkout", "--quiet", "-B", branch, "origin/main"]);
    const sha = await commitFile(clone, file, content, `[M1-T01] add ${file}`);
    await git(["push", "--quiet", "-u", "origin", branch]);
    return sha;
  };
  const remoteFile = async (path: string, ref = "main") =>
    (await runGit(["show", `${ref}:${path}`], { cwd: bare })).stdout;
  return { dir, bare, clone, provider, git, pushBranch, remoteFile };
};

const code = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(HqError);
  return (error as HqError).code;
};

describe("LocalBareGitProvider", () => {
  it("is the test-only 'local' kind and reports access to a protected default branch", async () => {
    const { provider } = await setup();
    expect(provider.kind).toBe("local");
    expect(await provider.checkAccess()).toEqual({
      canPush: true,
      canOpenPR: true,
      defaultBranch: "main",
      protected: true,
    });
  });

  it("opens a PR only for a pushed branch, keeps the [task] title, and refuses a duplicate", async () => {
    const { provider, pushBranch } = await setup();
    expect(
      await code(
        provider.createPullRequest({
          branch: "meera/M1-T01-hello",
          title: "[M1-T01] Hello",
          body: "",
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    const head = await pushBranch("meera/M1-T01-hello");
    const pr = await provider.createPullRequest({
      branch: "meera/M1-T01-hello",
      title: "[M1-T01] Hello",
      body: "Adds hello",
    });
    expect(pr).toMatchObject({ number: 1, state: "open", headSha: head, title: "[M1-T01] Hello" });
    expect(
      await code(
        provider.createPullRequest({
          branch: "meera/M1-T01-hello",
          title: "[M1-T01] Again",
          body: "",
        }),
      ),
    ).toBe("CONFLICT");
    expect((await provider.listPullRequests()).map((p) => p.number)).toEqual([1]);
  });

  it("notices a new push to an open PR and filters by `since`", async () => {
    const { provider, pushBranch, clone, git } = await setup();
    await pushBranch("meera/M1-T01-hello");
    const first = await provider.createPullRequest({
      branch: "meera/M1-T01-hello",
      title: "[M1-T01] Hello",
      body: "",
    });
    expect(await provider.listPullRequests(first.updatedAt)).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newHead = await commitFile(clone, "src/hello.txt", "hello again\n");
    await git(["push", "--quiet"]);
    const [updated] = await provider.listPullRequests(first.updatedAt);
    expect(updated).toMatchObject({ number: 1, headSha: newHead });
  });

  it("merges into the default branch with a merge commit, exactly once", async () => {
    const { provider, pushBranch, remoteFile, bare } = await setup();
    await pushBranch("meera/M1-T01-hello");
    await provider.createPullRequest({
      branch: "meera/M1-T01-hello",
      title: "[M1-T01] Hello",
      body: "",
    });
    await provider.merge(1);
    expect(await remoteFile("src/hello.txt")).toBe("hello\n");
    const parents = (
      await runGit(["log", "-1", "--format=%P", "main"], { cwd: bare })
    ).stdout.trim();
    expect(parents.split(" ")).toHaveLength(2);
    const subject = (
      await runGit(["log", "-1", "--format=%s", "main"], { cwd: bare })
    ).stdout.trim();
    expect(subject).toBe("Merge pull request #1 from meera/M1-T01-hello");
    const [pr] = await provider.listPullRequests();
    expect(pr?.state).toBe("merged");
    expect(await code(provider.merge(1))).toBe("PR_NOT_OPEN");
    expect(await code(provider.merge(99))).toBe("NOT_FOUND");
  });

  it("refuses a conflicting merge and leaves the default branch untouched", async () => {
    const { provider, pushBranch, bare } = await setup();
    await pushBranch("a/M1-T01-x", "README.md", "from branch a\n");
    await pushBranch("b/M1-T02-y", "README.md", "from branch b\n");
    await provider.createPullRequest({ branch: "a/M1-T01-x", title: "[M1-T01] A", body: "" });
    await provider.createPullRequest({ branch: "b/M1-T02-y", title: "[M1-T02] B", body: "" });
    await provider.merge(1);
    const before = (await runGit(["rev-parse", "main"], { cwd: bare })).stdout;
    const error: unknown = await provider.merge(2).catch((e: unknown) => e);
    expect((error as HqError).code).toBe("CONFLICT");
    expect((error as HqError).fix).toMatch(/Rebase b\/M1-T02-y on main/);
    expect((await runGit(["rev-parse", "main"], { cwd: bare })).stdout).toBe(before);
    expect((await provider.listPullRequests()).find((p) => p.number === 2)?.state).toBe("open");
  });

  it("reverts a merged PR through a new revert PR", async () => {
    const { provider, pushBranch, remoteFile } = await setup();
    await pushBranch("meera/M1-T01-hello");
    await provider.createPullRequest({
      branch: "meera/M1-T01-hello",
      title: "[M1-T01] Hello",
      body: "",
    });
    expect(await code(provider.revert(1))).toBe("PR_NOT_OPEN");
    await provider.merge(1);
    const revert = await provider.revert(1);
    expect(revert).toMatchObject({
      number: 2,
      branch: "revert-1",
      title: 'Revert "[M1-T01] Hello"',
      state: "open",
    });
    await expect(remoteFile("src/hello.txt", "revert-1")).rejects.toThrow();
    await provider.merge(2);
    await expect(remoteFile("src/hello.txt")).rejects.toThrow();
  });

  it("gives distinct numbers when two providers open PRs at the same time (store lock)", async () => {
    const { bare, pushBranch } = await setup();
    await pushBranch("a/M1-T01-a", "a.txt");
    await pushBranch("b/M1-T02-b", "b.txt");
    const [one, two] = [createLocalBareGitProvider({ bare }), createLocalBareGitProvider({ bare })];
    const prs = await Promise.all([
      one.createPullRequest({ branch: "a/M1-T01-a", title: "[M1-T01] A", body: "" }),
      two.createPullRequest({ branch: "b/M1-T02-b", title: "[M1-T02] B", body: "" }),
    ]);
    expect(prs.map((p) => p.number).sort()).toEqual([1, 2]);
    expect(JSON.parse(readFileSync(join(bare, "kdsah-prs.json"), "utf8"))).toMatchObject({
      next: 3,
    });
  });

  it("refuses branch names that could be read as git options", async () => {
    const { provider } = await setup();
    expect(
      await code(
        provider.createPullRequest({ branch: "--upload-pack=evil", title: "x", body: "" }),
      ),
    ).toBe("VALIDATION_FAILED");
  });

  it("reports a damaged store file plainly", async () => {
    const { provider, bare } = await setup();
    writeFileSync(join(bare, "kdsah-prs.json"), "{ nope");
    expect(await code(provider.listPullRequests())).toBe("CONFIG_INVALID");
  });

  // Review of PR #10.
  it("refuses to merge commits pushed after the PR was last checked", async () => {
    const { provider, pushBranch, clone, git, bare } = await setup();
    await pushBranch("meera/M1-T01-hello");
    await provider.createPullRequest({
      branch: "meera/M1-T01-hello",
      title: "[M1-T01] Hello",
      body: "",
    });
    await commitFile(clone, "src/unchecked.txt", "not reviewed\n");
    await git(["push", "--quiet"]);
    const error: unknown = await provider.merge(1).catch((e: unknown) => e);
    expect((error as HqError).code).toBe("CONFLICT");
    expect((error as HqError).message).toMatch(/changed since it was checked \(new push\)/);
    await expect(runGit(["show", "main:src/unchecked.txt"], { cwd: bare })).rejects.toThrow();
    await provider.listPullRequests();
    await provider.merge(1);
  });

  it("opens a second revert on a fresh branch while the first revert PR is still open", async () => {
    const { provider, pushBranch } = await setup();
    await pushBranch("meera/M1-T01-hello");
    await provider.createPullRequest({
      branch: "meera/M1-T01-hello",
      title: "[M1-T01] Hello",
      body: "",
    });
    await provider.merge(1);
    expect((await provider.revert(1)).branch).toBe("revert-1");
    expect((await provider.revert(1)).branch).toBe("revert-1-2");
  });

  it("explains a revert that has nothing left to undo, without a raw git error", async () => {
    const { provider, pushBranch } = await setup();
    await pushBranch("meera/M1-T01-hello");
    await provider.createPullRequest({
      branch: "meera/M1-T01-hello",
      title: "[M1-T01] Hello",
      body: "",
    });
    await provider.merge(1);
    await provider.merge((await provider.revert(1)).number);
    const error: unknown = await provider.revert(1).catch((e: unknown) => e);
    expect((error as HqError).code).toBe("CONFLICT");
    expect((error as HqError).message).toMatch(/cannot be reverted cleanly/);
  });

  it("never treats an unreadable store as empty", async () => {
    const { provider, bare } = await setup();
    mkdirSync(join(bare, "kdsah-prs.json"));
    expect(await code(provider.listPullRequests())).toBe("STORAGE_FAILED");
  });

  it("waits for a live lock and takes over a stale one", async () => {
    const { provider, bare } = await setup();
    const lock = join(bare, "kdsah-prs.lock");
    writeFileSync(lock, "someone-else");
    const started = Date.now();
    const waiting = provider.listPullRequests();
    setTimeout(() => {
      rmSync(lock, { force: true });
    }, 200);
    await waiting;
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);

    writeFileSync(lock, "crashed-process");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    await provider.listPullRequests();
  });

  it("rejects a hand-edited store whose branch could be read as a git option", async () => {
    const { provider, bare } = await setup();
    writeFileSync(
      join(bare, "kdsah-prs.json"),
      JSON.stringify({
        version: 1,
        next: 2,
        prs: [
          {
            number: 1,
            branch: "--upload-pack=x",
            title: "x",
            body: "",
            state: "open",
            headSha: "a".repeat(40),
            createdAt: "t",
            updatedAt: "t",
          },
        ],
      }),
    );
    expect(await code(provider.merge(1))).toBe("CONFIG_INVALID");
  });
});

describe("LocalBareGitProvider diff (ADR 0051)", () => {
  const ident = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
  it("shows what merging exactly the head brings in, from the merge base, with renames", async () => {
    const { clone, provider, git, pushBranch } = await setup();
    await git(["checkout", "--quiet", "-B", "base-files", "origin/main"]);
    await commitFile(clone, "src/keep.txt", "one\ntwo\n");
    await commitFile(clone, "src/old name.txt", "same content for a rename\n".repeat(5));
    await git(["push", "--quiet", "origin", "base-files:main"]);
    const head = await pushBranch("meera/M1-T01-x", "src/new.txt", "fresh\n");
    await commitFile(clone, "src/keep.txt", "one\nTWO\n");
    await git(["mv", "src/old name.txt", "src/new name.txt"]);
    await git([...ident, "commit", "--quiet", "-m", "rename"]);
    const tip = (await git(["rev-parse", "HEAD"])).stdout.trim();
    await git(["push", "--quiet", "origin", "meera/M1-T01-x"]);
    // The default branch moves on afterwards: the diff still starts at the merge base.
    await git(["checkout", "--quiet", "-B", "later", "origin/main"]);
    await commitFile(clone, "src/other.txt", "later\n");
    await git(["push", "--quiet", "origin", "later:main"]);

    const diff = await provider.diff(1, tip);
    expect(diff.head).toBe(tip);
    expect(diff.truncated).toBe(false);
    const byPath = Object.fromEntries(diff.files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual(["src/keep.txt", "src/new name.txt", "src/new.txt"]);
    expect(byPath["src/new.txt"]).toMatchObject({ status: "added", additions: 1, deletions: 0 });
    expect(byPath["src/new.txt"]?.patch).toContain("+fresh");
    expect(byPath["src/keep.txt"]).toMatchObject({
      status: "modified",
      additions: 1,
      deletions: 1,
    });
    expect(byPath["src/new name.txt"]).toMatchObject({
      status: "renamed",
      previousPath: "src/old name.txt",
    });
    // An earlier head of the same PR still has its own diff.
    const first = await provider.diff(1, head);
    expect(first.files.map((f) => f.path)).toEqual(["src/new.txt"]);
  });

  it("refuses a commit the repository does not have, and anything that is not a commit id", async () => {
    const { provider } = await setup();
    expect(await code(provider.diff(1, "f".repeat(40)))).toBe("NOT_FOUND");
    expect(await code(provider.diff(1, "--output=x"))).toBe("VALIDATION_FAILED");
  });
});
