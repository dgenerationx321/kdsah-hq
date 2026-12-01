#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HookConfigSchema, type HookConfig } from "./config.js";
import { checkPush, parseBranch, parsePushLines, scanSecrets, secretFile } from "./policy.js";

/**
 * The git hooks of an agent clone (§2.6), run by the shims HQ installs:
 * `node runner.js <pre-push|pre-commit|commit-msg> [git's arguments]`.
 *
 * git is called with this process's own environment on purpose: inside a hook git sets GIT_DIR and
 * GIT_INDEX_FILE (a temporary index for `git commit -a` or `git commit <paths>`), and the checks
 * must see exactly what is being committed.
 */

const git = (args: string[]): { status: number; stdout: string } => {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: result.status ?? 1, stdout: result.stdout };
};

const refuse = (lines: string[]): never => {
  process.stderr.write(`${lines.map((line) => `KDSah-HQ: ${line}`).join("\n")}\n`);
  process.exit(1);
};

const loadConfig = (): HookConfig => {
  const gitDir = git(["rev-parse", "--git-dir"]).stdout.trim();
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

const prePush = (config: HookConfig): void => {
  const stdin = readFileSync(0, "utf8");
  const refusals = checkPush(parsePushLines(stdin), {
    defaultBranch: config.defaultBranch,
    agentId: config.agentId,
    isAncestor: (ancestor, sha) => {
      if (git(["cat-file", "-e", `${ancestor}^{commit}`]).status !== 0) return undefined;
      return git(["merge-base", "--is-ancestor", ancestor, sha]).status === 0;
    },
  });
  if (refusals.length > 0) refuse(refusals);
};

const preCommit = (config: HookConfig): void => {
  const branch = currentBranch();
  if (branch === undefined) refuse(["Commit on a task branch, not on a detached HEAD."]);
  const checked = parseBranch(config.agentId, branch ?? "");
  if (!checked.ok) refuse([checked.reason]);

  const ident = git(["var", "GIT_AUTHOR_IDENT"]).stdout;
  const expected = `${config.authorName} <${config.authorEmail}>`;
  if (!ident.startsWith(`${expected} `)) {
    refuse([`Commits must be authored as ${expected}; do not change user.name or user.email.`]);
  }

  const files = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    .stdout.split("\0")
    .filter((path) => path !== "");
  const secretFiles = files.filter(secretFile);
  const added = git([
    "diff",
    "--cached",
    "--no-color",
    "--no-ext-diff",
    "-U0",
    "--diff-filter=ACMR",
  ])
    .stdout.split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1));
  const findings = scanSecrets(added);
  if (secretFiles.length > 0 || findings.length > 0) {
    refuse([
      ...secretFiles.map(
        (path) => `${path} holds secrets by convention and must not be committed.`,
      ),
      ...[...new Set(findings.map((f) => f.name))].map(
        (name) =>
          `The staged changes contain what looks like a ${name}; remove it before committing.`,
      ),
      "Secrets belong in HQ's keychain, never in the repository.",
    ]);
  }
};

const commitMsg = (config: HookConfig, messageFile: string | undefined): void => {
  if (messageFile === undefined) refuse(["commit-msg was run without a message file."]);
  const checked = parseBranch(config.agentId, currentBranch() ?? "");
  if (!checked.ok) return refuse([checked.reason]);
  const result = git([
    "interpret-trailers",
    "--in-place",
    "--if-exists",
    "replace",
    "--trailer",
    `HQ-Task: ${checked.taskId}`,
    messageFile ?? "",
  ]);
  if (result.status !== 0) refuse(["Could not add the HQ-Task trailer to the commit message."]);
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
