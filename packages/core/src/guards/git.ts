import { baseName, type SimpleCommand } from "./shell.js";

/** Why a git command is refused, as a rule id and a plain sentence for the agent. */
export interface GitViolation {
  rule:
    "default-branch-push" | "force-push" | "ref-deletion" | "hook-bypass" | "unknown-push-target";
  reason: string;
}

/** Global git options that take a value (`git -C dir push`, `git -c k=v push`). */
const GLOBAL_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
]);

/** The git subcommand and its arguments, or undefined when `cmd` is not git. */
export const gitInvocation = (
  cmd: SimpleCommand,
): { sub: string; args: string[]; config: string[] } | undefined => {
  const [prog, ...rest] = cmd.argv;
  if (prog === undefined || baseName(prog).replace(/\.exe$/i, "") !== "git") return undefined;
  const config: string[] = [];
  let i = 0;
  while (i < rest.length) {
    const a = rest[i] ?? "";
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
  return sub === undefined ? undefined : { sub, args: rest.slice(i + 1), config };
};

const refName = (ref: string): string => ref.replace(/^refs\/heads\//, "");

/**
 * Checks one git command for what §1.8 / §1.11 forbid an agent: pushing to the default branch, force
 * pushes, deleting refs, and skipping or redirecting the clone's git hooks (which enforce the same
 * rules a second time). A push target HQ cannot read (a `$VAR`, a substitution) is refused too.
 */
export const checkGit = (cmd: SimpleCommand, defaultBranch: string): GitViolation | undefined => {
  const git = gitInvocation(cmd);
  if (git === undefined) return undefined;
  if (git.config.some((c) => /^core\.hookspath=/i.test(c))) {
    return {
      rule: "hook-bypass",
      reason: "Changing core.hooksPath would switch off the clone's git hooks",
    };
  }
  if (git.sub === "config" && git.args.some((a) => /^core\.hookspath$/i.test(a))) {
    return {
      rule: "hook-bypass",
      reason: "Changing core.hooksPath would switch off the clone's git hooks",
    };
  }
  if (
    (git.sub === "commit" || git.sub === "push" || git.sub === "merge") &&
    git.args.some((a) => a === "--no-verify" || (git.sub === "commit" && a === "-n"))
  ) {
    return {
      rule: "hook-bypass",
      reason: "--no-verify skips the git hooks that protect the repository",
    };
  }
  if (git.sub !== "push") return undefined;

  const positional: string[] = [];
  for (let i = 0; i < git.args.length; i += 1) {
    const a = git.args[i] ?? "";
    if (
      a === "--force" ||
      a === "-f" ||
      a.startsWith("--force-with-lease") ||
      a === "--force-if-includes"
    ) {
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
    if (a === "--mirror" || a === "--all") {
      return {
        rule: "default-branch-push",
        reason: `${a} would push every branch, including ${defaultBranch}; push your task branch only`,
      };
    }
    if (a === "--delete" || (/^-[a-zA-Z]+$/.test(a) && a.includes("d"))) {
      return { rule: "ref-deletion", reason: "Deleting branches on the remote is not allowed" };
    }
    if (a === "-o" || a === "--push-option" || a === "--repo" || a === "--receive-pack") {
      i += 1;
      continue;
    }
    if (a.startsWith("-")) continue;
    positional.push(a);
  }
  // positional[0] is the remote; the rest are refspecs.
  for (const spec of positional.slice(1)) {
    if (spec.includes("$")) {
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
    const dst = spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : spec;
    if (refName(dst) === defaultBranch || refName(dst) === `heads/${defaultBranch}`) {
      return {
        rule: "default-branch-push",
        reason: `Code reaches ${defaultBranch} only through a pull request; push your task branch instead`,
      };
    }
  }
  if (positional[0]?.includes("$") === true) {
    return { rule: "unknown-push-target", reason: "HQ cannot tell which remote this pushes to" };
  }
  return undefined;
};
