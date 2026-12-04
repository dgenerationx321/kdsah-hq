import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HqError, type Clock, type GitProvider, type PR } from "@kdsah-hq/shared";
import { GitCommandError, runGit } from "../git/run.js";
import { capDiff, SHA_PATTERN } from "../diff.js";
import { parseGitDiff } from "./diff.js";
import { BRANCH_PATTERN, createPrStore, type PrStore, type StoredPr } from "./store.js";

/** Identity for merge and revert commits; passed with -c, never written to any git config. */
const HQ_IDENTITY = ["-c", "user.name=KDSah-HQ", "-c", "user.email=hq@kdsah-hq.local"];

/** Branch names are passed to git as arguments; one starting with "-" could be read as an option. */
const assertBranch = (branch: string): void => {
  if (!BRANCH_PATTERN.test(branch)) {
    throw new HqError("VALIDATION_FAILED", `"${branch}" is not a valid branch name`);
  }
};

const toPr = (stored: StoredPr): PR => ({
  number: stored.number,
  branch: stored.branch,
  title: stored.title,
  body: stored.body,
  state: stored.state,
  headSha: stored.headSha,
  ...(stored.mergeSha === undefined ? {} : { mergeSha: stored.mergeSha }),
  updatedAt: stored.updatedAt,
});

export interface LocalBareGitProviderOptions {
  /** Path of the bare repository (the "remote"). */
  bare: string;
  /** Defaults to the bare repo's HEAD branch. */
  defaultBranch?: string;
  clock?: Clock;
}

/**
 * A `GitProvider` over a local bare repository (ADR 0001, tests only). Pull requests live in a small
 * JSON file next to the repo; merges and reverts are real git operations in a temporary clone, so
 * the Phase 0 gate runs the whole PR flow with real git and no network.
 */
export const createLocalBareGitProvider = (options: LocalBareGitProviderOptions): GitProvider => {
  const { bare } = options;
  const clock = options.clock ?? { now: () => new Date() };
  const store = createPrStore(bare);
  const now = (): string => clock.now().toISOString();

  const git = (args: string[], cwd = bare) => runGit(args, { cwd });

  const defaultBranch = async (): Promise<string> =>
    options.defaultBranch ?? (await git(["symbolic-ref", "--short", "HEAD"])).stdout.trim();

  /** The commit a branch points at on the remote, or undefined if it does not exist. */
  const remoteHead = async (branch: string): Promise<string | undefined> => {
    try {
      return (
        await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])
      ).stdout.trim();
    } catch {
      return undefined;
    }
  };

  /** Runs `fn` in a fresh clone of the remote, then deletes the clone. */
  const inClone = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
    const dir = mkdtempSync(join(tmpdir(), "kdsah-hq-merge-"));
    try {
      await runGit(["clone", "--quiet", "--", bare, dir], { cwd: tmpdir() });
      return await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  };

  const find = (current: PrStore, n: number): StoredPr => {
    const pr = current.prs.find((p) => p.number === n);
    if (pr === undefined) throw new HqError("NOT_FOUND", `There is no pull request #${String(n)}`);
    return pr;
  };

  const replace = (current: PrStore, pr: StoredPr): PrStore => ({
    ...current,
    prs: current.prs.map((p) => (p.number === pr.number ? pr : p)),
  });

  const createIn = async (
    current: PrStore,
    input: { branch: string; title: string; body: string },
  ): Promise<{ store: PrStore; result: PR }> => {
    assertBranch(input.branch);
    const head = await remoteHead(input.branch);
    if (head === undefined) {
      throw new HqError("VALIDATION_FAILED", `Branch ${input.branch} has not been pushed`, {
        fix: `Push it first: git push -u origin ${input.branch}`,
      });
    }
    const open = current.prs.find((p) => p.branch === input.branch && p.state === "open");
    if (open !== undefined) {
      throw new HqError(
        "CONFLICT",
        `Pull request #${String(open.number)} is already open for ${input.branch}`,
      );
    }
    const at = now();
    const pr: StoredPr = {
      number: current.next,
      branch: input.branch,
      title: input.title,
      body: input.body,
      state: "open",
      headSha: head,
      createdAt: at,
      updatedAt: at,
    };
    return {
      store: { ...current, next: current.next + 1, prs: [...current.prs, pr] },
      result: toPr(pr),
    };
  };

  return {
    kind: "local",

    checkAccess: async () => ({
      canPush: true,
      canOpenPR: true,
      defaultBranch: await defaultBranch(),
      protected: true,
    }),

    // The local remote has no server-side protection; the pre-push hook arrives in Phase 1.
    protectDefaultBranch: () => Promise.resolve(),

    createPullRequest: (input) => store.update((current) => createIn(current, input)),

    listPullRequests: (since) =>
      store.update(async (current) => {
        let changed = false;
        const prs: StoredPr[] = [];
        for (const pr of current.prs) {
          const head = pr.state === "open" ? await remoteHead(pr.branch) : undefined;
          if (head !== undefined && head !== pr.headSha) {
            // A new push to an open PR (§2.5: checks run again).
            prs.push({ ...pr, headSha: head, updatedAt: now() });
            changed = true;
          } else {
            prs.push(pr);
          }
        }
        const next = { ...current, prs };
        const result = prs.filter((pr) => since === undefined || pr.updatedAt > since).map(toPr);
        return changed ? { store: next, result } : { result };
      }),

    getReviews: () => Promise.resolve([]),
    getChecks: () => Promise.resolve({ state: "none" }),

    merge: (n) =>
      store.update(async (current) => {
        const pr = find(current, n);
        if (pr.state !== "open") {
          throw new HqError("PR_NOT_OPEN", `Pull request #${String(n)} is ${pr.state}, not open`);
        }
        assertBranch(pr.branch);
        // Merge exactly the commit that was checked; a push since then must be checked again.
        const head = await remoteHead(pr.branch);
        if (head !== pr.headSha) {
          throw new HqError(
            "CONFLICT",
            `Pull request #${String(n)} changed since it was checked (${head === undefined ? "branch deleted" : "new push"})`,
            { fix: "List pull requests again so the new state is picked up; checks run again." },
          );
        }
        const target = await defaultBranch();
        const mergeSha = await inClone(async (dir) => {
          await runGit(["checkout", "--quiet", target], { cwd: dir });
          try {
            await runGit(
              [
                ...HQ_IDENTITY,
                "merge",
                "--no-ff",
                "--no-edit",
                "-m",
                `Merge pull request #${String(n)} from ${pr.branch}`,
                pr.headSha,
              ],
              { cwd: dir },
            );
          } catch (error) {
            const conflict =
              error instanceof GitCommandError &&
              /CONFLICT|Automatic merge failed/.test(`${error.stdout}
${error.stderr}`);
            if (!conflict) throw error;
            throw new HqError(
              "CONFLICT",
              `Pull request #${String(n)} cannot be merged automatically`,
              {
                cause: error,
                fix: `Rebase ${pr.branch} on ${target} and push again.`,
              },
            );
          }
          await runGit(["push", "--quiet", "origin", target], { cwd: dir });
          return (await runGit(["rev-parse", "HEAD"], { cwd: dir })).stdout.trim();
        });
        return {
          store: replace(current, { ...pr, state: "merged", mergeSha, updatedAt: now() }),
          result: undefined,
        };
      }),

    async diff(_n, head) {
      if (!SHA_PATTERN.test(head)) {
        throw new HqError("VALIDATION_FAILED", `"${head}" is not a commit id`);
      }
      const target = await defaultBranch();
      assertBranch(target);
      let base: string;
      try {
        base = (
          await git(["merge-base", `refs/heads/${target}`, `${head}^{commit}`])
        ).stdout.trim();
      } catch (cause) {
        throw new HqError("NOT_FOUND", `The commit ${head} is not in the repository`, { cause });
      }
      const range = [base, head];
      const flags = ["diff", "--no-color", "--no-ext-diff", "-M"];
      const [nameStatus, numstat, patch] = await Promise.all([
        git([...flags, "--name-status", "-z", ...range]),
        git([...flags, "--numstat", "-z", ...range]),
        git([...flags, ...range]),
      ]);
      return capDiff({
        base,
        head,
        files: parseGitDiff(nameStatus.stdout, numstat.stdout, patch.stdout),
      });
    },

    revert: (n) =>
      store.update(async (current) => {
        const pr = find(current, n);
        if (pr.state !== "merged" || pr.mergeSha === undefined) {
          throw new HqError(
            "PR_NOT_OPEN",
            `Pull request #${String(n)} is not merged, so it cannot be reverted`,
          );
        }
        const mergeSha = pr.mergeSha;
        const target = await defaultBranch();
        // A free branch name, checked before anything is pushed (a PR can be reverted again later).
        let branch = `revert-${String(n)}`;
        for (
          let k = 2;
          (await remoteHead(branch)) !== undefined || current.prs.some((p) => p.branch === branch);
          k += 1
        ) {
          branch = `revert-${String(n)}-${String(k)}`;
        }
        await inClone(async (dir) => {
          await runGit(["checkout", "--quiet", "-b", branch, `origin/${target}`], { cwd: dir });
          try {
            await runGit([...HQ_IDENTITY, "revert", "--no-edit", "-m", "1", mergeSha], {
              cwd: dir,
            });
          } catch (cause) {
            throw new HqError("CONFLICT", `Pull request #${String(n)} cannot be reverted cleanly`, {
              cause,
              fix: "It may already be reverted on the default branch, or later changes touch the same lines.",
            });
          }
          await runGit(["push", "--quiet", "origin", branch], { cwd: dir });
        });
        return createIn(current, {
          branch,
          title: `Revert "${pr.title}"`,
          body: `Reverts pull request #${String(n)}.`,
        });
      }),
  };
};
