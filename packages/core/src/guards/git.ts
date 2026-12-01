import {
  ALT_REPO,
  CONFIG_READ,
  EDITOR_CONFIG,
  GLOBAL_WITH_VALUE,
  KNOWN_SUBCOMMANDS,
  NOOP_EDITOR,
  SAFE_CONFIG,
} from "./git-policy.js";
import { checkPush } from "./git-push.js";
import { looksLikeUrl } from "./git-words.js";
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
    | "network"
    | "protected-config"
    | "unparsed-command";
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

export interface GitInvocation {
  sub: string;
  args: string[];
  config: string[];
  configEnv: boolean;
  /** `--git-dir`, `--work-tree`, `--exec-path` or `--namespace` was given. */
  altRepo: boolean;
}

/** The git subcommand and its arguments, or undefined when `cmd` is not git. */
export const gitInvocation = (cmd: SimpleCommand): GitInvocation | undefined => {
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
  let altRepo = false;
  let i = 0;
  while (i < rest.length) {
    const a = rest[i] ?? "";
    if (a.startsWith("--config-env")) configEnv = true;
    if (ALT_REPO.has(a.split("=")[0] ?? "")) altRepo = true;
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
  return sub === undefined
    ? undefined
    : { sub, args: rest.slice(i + 1), config, configEnv, altRepo };
};

const hasNoVerify = (args: readonly string[]): boolean =>
  args.some((a) => a.startsWith("--no-veri"));

const configViolation = (key: string | undefined, how: string): GitViolation => ({
  rule: /^core\.hookspath$/i.test(key ?? "") ? "hook-bypass" : "git-config",
  reason: `${how} ${key ?? "(unknown)"} is not allowed (it can run code, reach the network or skip hooks); only name, colour and display settings may change`,
});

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
  if (git.altRepo) {
    return {
      rule: "git-config",
      reason: "--git-dir, --work-tree and --exec-path point git elsewhere; they are not allowed",
    };
  }
  const safeValue = (c: string): boolean => {
    const eq = c.indexOf("=");
    const key = eq < 0 ? c : c.slice(0, eq);
    const value = eq < 0 ? "" : c.slice(eq + 1);
    return SAFE_CONFIG.test(key) || (EDITOR_CONFIG.test(key) && NOOP_EDITOR.test(value));
  };
  const unsafe = git.config.find((c) => !safeValue(c));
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
      const noopEditor = EDITOR_CONFIG.test(names[0] ?? "") && NOOP_EDITOR.test(names[1] ?? "");
      if (names[0] === undefined || (!SAFE_CONFIG.test(names[0]) && !noopEditor)) {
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
    case "submodule":
      if (git.args.includes("foreach")) {
        return {
          rule: "git-config",
          reason: "git submodule foreach runs commands HQ cannot check",
        };
      }
      if (git.args.some((a) => looksLikeUrl(a))) {
        return { rule: "network", reason: "Fetch only from the project's remote (origin)" };
      }
      return undefined;
    case "clone":
    case "fetch":
    case "pull":
    case "ls-remote":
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
    case "rebase":
      if (git.args.some((a) => a === "-x" || a.startsWith("--exec") || /^-x./.test(a))) {
        return { rule: "git-config", reason: "git rebase --exec runs commands HQ cannot check" };
      }
      break;
    case "bisect":
      if (git.args[0] === "run") {
        return { rule: "git-config", reason: "git bisect run runs commands HQ cannot check" };
      }
      break;
    case "grep":
      if (git.args.some((a) => a.startsWith("-O") || a.startsWith("--open-files-in-pager"))) {
        return { rule: "git-config", reason: "git grep -O runs a program HQ cannot check" };
      }
      break;
    case "clean":
      if (git.args.some((a) => /^-[a-zA-Z]*[xX]/.test(a))) {
        return {
          rule: "protected-config",
          reason: "git clean -x would delete the files HQ manages; leave out -x/-X",
        };
      }
      break;
    case "stash":
      if (git.args.some((a) => a === "--all" || /^-[a-zA-Z]*a/.test(a))) {
        return {
          rule: "protected-config",
          reason: "git stash --all would remove the files HQ manages; leave out --all",
        };
      }
      break;
    case "apply":
      return {
        rule: "unparsed-command",
        reason: "HQ cannot see which files a patch file changes; edit the files directly",
      };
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
  if (git.sub === "push" && cmd.unknownArgs) {
    return {
      rule: "unknown-push-target",
      reason: "HQ cannot see all of this push's arguments (xargs)",
    };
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
