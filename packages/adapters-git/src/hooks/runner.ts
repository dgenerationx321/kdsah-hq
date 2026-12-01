#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { HookConfigSchema, type HookConfig } from "./config.js";
import {
  addedLines,
  checkPush,
  parseBranch,
  parsePushLines,
  scanSecrets,
  secretFile,
  type PushLine,
} from "./policy.js";

/**
 * The git hooks of an agent clone (§2.6, ADR 0014), run by the shims HQ installs:
 * `node runner.js <pre-push|pre-commit|commit-msg> [git's arguments]`.
 *
 * - pre-commit and commit-msg give early feedback on `git commit`.
 * - pre-push is the real gate: it re-checks every commit being pushed (author, `HQ-Task` trailer,
 *   secrets), because cherry-pick, am, revert and rebase create commits without running those hooks.
 *
 * git is called with this process's own environment on purpose: inside a hook git sets GIT_DIR and
 * GIT_INDEX_FILE (a temporary index for `git commit -a` or `git commit <paths>`), and the checks
 * must see exactly what is being committed. Every check fails closed.
 */

const ZERO_SHA = /^0+$/u;
/** More commits than this in one push are refused rather than scanned for minutes. */
const MAX_COMMITS = 500;

const refuse = (lines: string[]): never => {
  // Synchronous: a pipe write followed by process.exit can be cut off on macOS.
  writeSync(2, `${lines.map((line) => `KDSah-HQ: ${line}`).join("\n")}\n`);
  process.exit(1);
};

/** Runs git; `must` refuses (fails closed) when git fails or its output did not fit. */
const git = (args: string[], must = false): { status: number; stdout: string } => {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const status = result.error === undefined ? (result.status ?? 1) : 1;
  if (must && status !== 0) {
    refuse([`Could not check the changes (git ${args[0] ?? ""} failed); nothing was let through.`]);
  }
  return { status, stdout: result.stdout };
};

const loadConfig = (): HookConfig => {
  // The common git dir: linked worktrees have their own git dir, but the settings live in the main one.
  const gitDir = git(["rev-parse", "--git-common-dir"]).stdout.trim();
  const path = join(resolve(gitDir), "kdsah-hq", "hooks.json");
  try {
    return HookConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    // Without its config the hook cannot tell what is allowed: refuse rather than let anything by.
    return refuse([`The git hooks' settings (${path}) are missing or damaged; restart the agent.`]);
  }
};

const currentBranch = (): string | undefined => {
  const result = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.status === 0 ? result.stdout.trim() : undefined;
};

const nulList = (text: string): string[] => text.split("\0").filter((path) => path !== "");

/** Secret files added and secret-looking added lines, as refusal lines. */
const secretRefusals = (added: string[], diff: string, where: string): string[] => {
  const files = added.filter(secretFile);
  const names = [...new Set(scanSecrets(addedLines(diff)).map((f) => f.name))];
  return [
    ...files.map(
      (path) => `${where}: ${path} holds secrets by convention and must not be committed.`,
    ),
    ...names.map((name) => `${where}: the changes contain what looks like a ${name}.`),
  ];
};

const SECRET_HINT =
  "Secrets belong in HQ's keychain, never in the repository. A deliberate fake (test data) may carry the comment kdsah-hq:allow-secret on its line.";

/** The commits a push would add to the remote that it does not already have. */
const newCommits = (line: PushLine): string[] => {
  const exclude = ZERO_SHA.test(line.remoteSha) ? [] : [line.remoteSha];
  const listed = git(
    [
      "rev-list",
      "--no-merges",
      `--max-count=${String(MAX_COMMITS + 1)}`,
      line.localSha,
      "--not",
      ...exclude,
      "--remotes",
    ],
    true,
  ).stdout;
  return listed.split("\n").filter((sha) => sha !== "");
};

const checkCommit = (config: HookConfig, taskId: string, sha: string): string[] => {
  const short = sha.slice(0, 10);
  const refusals: string[] = [];
  const author = git(["log", "-1", "--format=%an <%ae>", sha], true).stdout.trim();
  const expected = `${config.authorName} <${config.authorEmail}>`;
  if (author !== expected) {
    refusals.push(`Commit ${short} is authored by ${author}, not ${expected}.`);
  }
  const trailer = git(
    ["log", "-1", "--format=%(trailers:key=HQ-Task,valueonly,separator=%x2C)", sha],
    true,
  ).stdout.trim();
  if (trailer !== taskId) {
    refusals.push(
      `Commit ${short} has no "HQ-Task: ${taskId}" trailer (made with cherry-pick, am or rebase?).`,
    );
  }
  const added = nulList(
    git(
      ["diff-tree", "--no-commit-id", "--root", "-r", "--name-only", "--diff-filter=A", "-z", sha],
      true,
    ).stdout,
  );
  const diff = git(
    [
      "diff-tree",
      "--no-commit-id",
      "--root",
      "-r",
      "-p",
      "-U0",
      "--no-color",
      "--no-ext-diff",
      sha,
    ],
    true,
  ).stdout;
  return [...refusals, ...secretRefusals(added, diff, `Commit ${short}`)];
};

const prePush = (config: HookConfig): void => {
  const lines = parsePushLines(readFileSync(0, "utf8"));
  const refusals = checkPush(lines, {
    defaultBranch: config.defaultBranch,
    agentId: config.agentId,
    isAncestor: (ancestor, sha) => {
      if (git(["cat-file", "-e", `${ancestor}^{commit}`]).status !== 0) return undefined;
      return git(["merge-base", "--is-ancestor", ancestor, sha]).status === 0;
    },
  });
  if (refusals.length > 0) refuse(refusals);
  for (const line of lines) {
    const branch = parseBranch(config.agentId, line.remoteRef.slice("refs/heads/".length));
    if (!branch.ok) continue; // already refused above
    const commits = newCommits(line);
    if (commits.length > MAX_COMMITS) {
      refuse([`Pushing more than ${String(MAX_COMMITS)} new commits at once is not allowed.`]);
    }
    const found = commits.flatMap((sha) => checkCommit(config, branch.taskId, sha));
    if (found.length > 0) refuse([...found, SECRET_HINT]);
  }
};

const preCommit = (config: HookConfig): void => {
  const branch = currentBranch();
  if (branch === undefined) refuse(["Commit on a task branch, not on a detached HEAD."]);
  const checked = parseBranch(config.agentId, branch ?? "");
  if (!checked.ok) refuse([checked.reason]);

  const ident = git(["var", "GIT_AUTHOR_IDENT"], true).stdout;
  const expected = `${config.authorName} <${config.authorEmail}>`;
  if (!ident.startsWith(`${expected} `)) {
    refuse([`Commits must be authored as ${expected}; do not change user.name or user.email.`]);
  }

  // Only newly added secret files: a repo may already track e.g. .env.development on purpose.
  const added = nulList(
    git(["diff", "--cached", "--name-only", "--diff-filter=A", "-z"], true).stdout,
  );
  const diff = git(
    ["diff", "--cached", "--no-color", "--no-ext-diff", "-U0", "--diff-filter=ACMRT"],
    true,
  ).stdout;
  const found = secretRefusals(added, diff, "Staged changes");
  if (found.length > 0) refuse([...found, SECRET_HINT]);
};

const commitMsg = (config: HookConfig, messageFile: string | undefined): void => {
  if (messageFile === undefined) refuse(["commit-msg was run without a message file."]);
  const checked = parseBranch(config.agentId, currentBranch() ?? "");
  // Off a task branch pre-commit refuses ordinary commits; a merge there (e.g. a pull on the default
  // branch) is simply left without a trailer — it can never be pushed anyway.
  if (!checked.ok) return;
  const file = messageFile ?? "";
  // A message without a final newline (a merge's MERGE_MSG) would get the trailer on its subject line.
  const text = readFileSync(file, "utf8");
  if (!text.endsWith("\n")) writeFileSync(file, `${text}\n`);
  git(
    [
      "interpret-trailers",
      "--in-place",
      "--if-exists",
      "replace",
      "--trailer",
      `HQ-Task: ${checked.taskId}`,
      file,
    ],
    true,
  );
};

const [hook, ...args] = process.argv.slice(2);
const config = loadConfig();
switch (hook) {
  case "pre-push":
    prePush(config);
    break;
  case "pre-commit":
    preCommit(config);
    break;
  case "commit-msg":
    commitMsg(config, args[0]);
    break;
  default:
    refuse([`Unknown hook ${hook ?? "(none)"}.`]);
}
