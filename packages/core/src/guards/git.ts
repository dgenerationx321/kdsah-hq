import { CONFIG_READ, GLOBAL_WITH_VALUE, KNOWN_SUBCOMMANDS, SAFE_CONFIG } from "./git-policy.js";
import { baseName, type SimpleCommand } from "./shell.js";

/** Why a git command is refused, as a rule id and a plain sentence for the agent. */
export interface GitViolation {
  rule:
    | "default-branch-push"
    | "force-push"
    | "ref-deletion"
    | "hook-bypass"
    | "unknown-push-target"
    | "git-config"
    | "network";
  reason: string;
}

/** Where the clone is when the command runs (read by the daemon; unknown when it cannot tell). */
export interface GitState {
  defaultBranch: string;
  /** The checked-out branch, if known. */
  currentBranch?: string;
  /** The current branch's upstream branch name on the remote (`main` for `origin/main`), if any. */
  upstream?: string;
}

/** The git subcommand and its arguments, or undefined when `cmd` is not git. */
export const gitInvocation = (
  cmd: SimpleCommand,
): { sub: string; args: string[]; config: string[]; configEnv: boolean } | undefined => {
  const [prog, ...rest] = cmd.argv;
  if (
    prog === undefined ||
    baseName(prog)
      .toLowerCase()
      .replace(/\.exe$/, "") !== "git"
  ) {
    return undefined;
  }
  const config: string[] = [];
  let configEnv = false;
  let i = 0;
  while (i < rest.length) {
    const a = rest[i] ?? "";
    if (a.startsWith("--config-env")) configEnv = true;
    if (GLOBAL_WITH_VALUE.has(a)) {
      if (a === "-c") config.push(rest[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (a.startsWith("-c") && a.length > 2) config.push(a.slice(2));
    if (a.startsWith("-")) {
      i += 1;
      continue;
    }
    break;
  }
  const sub = rest[i];
  return sub === undefined ? undefined : { sub, args: rest.slice(i + 1), config, configEnv };
};

const refName = (ref: string): string => ref.replace(/^refs\/heads\//, "").replace(/^heads\//, "");
const looksLikeUrl = (s: string): boolean =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[^@/\s]+@[^:/\s]+:/.test(s) || s.includes("::");
const hasNoVerify = (args: readonly string[]): boolean =>
  args.some((a) => a.startsWith("--no-veri"));

const configViolation = (key: string | undefined, how: string): GitViolation => ({
  rule: /^core\.hookspath$/i.test(key ?? "") ? "hook-bypass" : "git-config",
  reason: `${how} ${key ?? "(unknown)"} is not allowed (it can run code, reach the network or skip hooks); only name, colour and display settings may change`,
});

const checkPush = (
  cmd: SimpleCommand,
  args: readonly string[],
  state: GitState,
): GitViolation | undefined => {
  const { defaultBranch } = state;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (a === "--force" || a.startsWith("--force-with-lease") || a === "--force-if-includes") {
      return {
        rule: "force-push",
        reason: "Force pushes are not allowed; push a new commit instead",
      };
    }
    if (/^-[a-zA-Z]+$/.test(a) && a.includes("f")) {
      return {
        rule: "force-push",
        reason: "Force pushes are not allowed; push a new commit instead",
      };
    }
    if (a === "--mirror" || a === "--all" || a === "--branches") {
      return {
        rule: "default-branch-push",
        reason: `${a} would push every branch, including ${defaultBranch}; push your task branch only`,
      };
    }
    if (a === "--delete" || a === "--prune" || (/^-[a-zA-Z]+$/.test(a) && a.includes("d"))) {
      return { rule: "ref-deletion", reason: "Deleting branches on the remote is not allowed" };
    }
    if (a.startsWith("--repo") || a.startsWith("--receive-pack") || a.startsWith("--exec")) {
      return {
        rule: "unknown-push-target",
        reason: `${a} is not allowed; push to origin with your task branch`,
      };
    }
    if (a === "-o" || a === "--push-option") {
      i += 1;
      continue;
    }
    if (a.startsWith("-")) continue;
    positional.push(a);
  }

  const remote = positional[0];
  if (
    remote !== undefined &&
    (remote.includes("$") || looksLikeUrl(remote) || remote.includes("/"))
  ) {
    return {
      rule: "unknown-push-target",
      reason: "Push only to the project's remote by name (origin)",
    };
  }
  const globbed = new Set(cmd.globs);
  const specs = positional.slice(1);
  // No refspec (or only HEAD/@): git pushes the current branch, to its upstream or a same-named branch.
  if (specs.length === 0 || specs.every((s) => s === "HEAD" || s === "@")) {
    if (state.currentBranch === undefined) {
      return {
        rule: "unknown-push-target",
        reason:
          "HQ cannot tell which branch this pushes; name your task branch (git push origin <branch>)",
      };
    }
    if (
      state.currentBranch === defaultBranch ||
      (specs.length === 0 && state.upstream === defaultBranch)
    ) {
      return {
        rule: "default-branch-push",
        reason: `This would push to ${defaultBranch}; code reaches it only through a pull request`,
      };
    }
    return undefined;
  }
  for (const spec of specs) {
    if (spec.includes("$") || globbed.has(spec)) {
      return {
        rule: "unknown-push-target",
        reason: `HQ cannot tell where "${spec}" pushes to; name your task branch`,
      };
    }
    if (spec.startsWith("+")) {
      return {
        rule: "force-push",
        reason: "A +refspec is a force push; push a new commit instead",
      };
    }
    if (spec.startsWith(":")) {
      return { rule: "ref-deletion", reason: "Deleting branches on the remote is not allowed" };
    }
    const colon = spec.indexOf(":");
    const src = colon < 0 ? spec : spec.slice(0, colon);
    const dst = colon < 0 ? spec : spec.slice(colon + 1);
    const target =
      colon < 0 && (src === "HEAD" || src === "@") ? state.currentBranch : refName(dst);
    if (target === undefined) {
      return { rule: "unknown-push-target", reason: "HQ cannot tell which branch this pushes" };
    }
    if (target === defaultBranch) {
      return {
        rule: "default-branch-push",
        reason: `Code reaches ${defaultBranch} only through a pull request; push your task branch instead`,
      };
    }
  }
  return undefined;
};

/**
 * Checks one git command for what §1.8 / §1.11 forbid an agent (ADR 0009): pushing to the default
 * branch (named, or implied by the current branch or its upstream), force pushes, deleting refs,
 * skipping or redirecting the clone's git hooks, pushing to anything but a remote name, settings that
 * can run code, and aliases. A push target HQ cannot read is refused.
 */
export const checkGit = (cmd: SimpleCommand, state: GitState): GitViolation | undefined => {
  const git = gitInvocation(cmd);
  if (git === undefined) return undefined;
  if (git.configEnv) {
    return {
      rule: "git-config",
      reason: "--config-env can change any git setting; it is not allowed",
    };
  }
  const unsafe = git.config.find((c) => !SAFE_CONFIG.test(c.split("=")[0] ?? ""));
  if (unsafe !== undefined) return configViolation(unsafe.split("=")[0], "git -c");
  if (!KNOWN_SUBCOMMANDS.has(git.sub)) {
    return {
      rule: "git-config",
      reason: `"git ${git.sub}" is not a git command HQ allows (aliases are not allowed)`,
    };
  }
  switch (git.sub) {
    case "config": {
      if (git.args.some((a) => CONFIG_READ.has(a))) return undefined;
      const names = git.args.filter((a) => !a.startsWith("-"));
      if (names.length === 1) return undefined; // `git config key` reads
      if (names[0] === undefined || !SAFE_CONFIG.test(names[0])) {
        return configViolation(names[0], "Changing git setting");
      }
      return undefined;
    }
    case "remote":
      if (
        ["add", "set-url", "rename", "remove", "rm", "set-head", "prune"].includes(
          git.args[0] ?? "",
        )
      ) {
        return { rule: "git-config", reason: "Changing the clone's remotes is not allowed" };
      }
      return undefined;
    case "clone":
    case "fetch":
    case "pull":
    case "ls-remote":
    case "submodule":
      if (hasNoVerify(git.args)) {
        return {
          rule: "hook-bypass",
          reason: "--no-verify skips the git hooks that protect the repository",
        };
      }
      if (git.args.some((a) => looksLikeUrl(a))) {
        return { rule: "network", reason: "Fetch only from the project's remote (origin)" };
      }
      return undefined;
    default:
      break;
  }
  const verifying = ["commit", "merge", "push", "rebase", "am", "cherry-pick", "revert"];
  if (verifying.includes(git.sub)) {
    const shortN = git.sub === "commit" && git.args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a));
    if (hasNoVerify(git.args) || shortN) {
      return {
        rule: "hook-bypass",
        reason: "--no-verify skips the git hooks that protect the repository",
      };
    }
  }
  return git.sub === "push" ? checkPush(cmd, git.args, state) : undefined;
};

/** True if the command changes which branch is checked out or what it tracks. */
export const switchesBranch = (cmd: SimpleCommand): boolean => {
  const git = gitInvocation(cmd);
  if (git === undefined) return false;
  if (git.sub === "switch") return true;
  if (git.sub === "checkout") return !git.args.includes("--");
  if (git.sub === "branch") {
    return git.args.some(
      (a) => a === "--set-upstream-to" || a.startsWith("--set-upstream-to=") || a === "-u",
    );
  }
  return false;
};
