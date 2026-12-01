import type { GitState, GitViolation } from "./git.js";
import { PUSH_DANGEROUS, PUSH_FLAGS } from "./git-policy.js";
import { looksLikeUrl, refName } from "./git-words.js";
import type { SimpleCommand } from "./shell.js";

/** `git push`: options from an exact list, targets resolved against the real branch (ADR 0009). */

export const checkPush = (
  cmd: SimpleCommand,
  args: readonly string[],
  state: GitState,
): GitViolation | undefined => {
  const { defaultBranch } = state;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (a === "-o" || a === "--push-option") {
      i += 1;
      continue;
    }
    if (a.startsWith("--push-option=") || a === "--") continue;
    if (!a.startsWith("-")) {
      positional.push(a);
      continue;
    }
    const name = a.split("=")[0] ?? a;
    const danger = PUSH_DANGEROUS.find(
      ([long]) => (name.length > 3 && long.startsWith(name)) || name.startsWith(long),
    );
    if (danger !== undefined) {
      const [long, rule] = danger;
      const reasons = {
        "force-push": "Force pushes are not allowed; push a new commit instead",
        "default-branch-push": `${long} would push every branch, including ${defaultBranch}; push your task branch only`,
        "ref-deletion": "Deleting branches on the remote is not allowed",
        "unknown-push-target": `${long} is not allowed; push to origin with your task branch`,
      } as const;
      return { rule, reason: reasons[rule] };
    }
    if (/^-[a-zA-Z0-9]+$/.test(a)) {
      if (a.includes("f")) {
        return {
          rule: "force-push",
          reason: "Force pushes are not allowed; push a new commit instead",
        };
      }
      if (a.includes("d")) {
        return { rule: "ref-deletion", reason: "Deleting branches on the remote is not allowed" };
      }
      if (Array.from(a.slice(1)).every((ch) => PUSH_FLAGS.has(`-${ch}`))) continue;
    }
    if (PUSH_FLAGS.has(name)) continue;
    return { rule: "unknown-push-target", reason: `git push ${a} is not an option HQ allows` };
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
    if (spec.includes("$") || spec.includes("*") || globbed.has(spec)) {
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
