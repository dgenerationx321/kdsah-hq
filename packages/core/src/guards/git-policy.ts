/** What an agent may do with git (ADR 0009): its subcommands and the settings it may change. */

/** Global git options that take a value (`git -C dir push`, `git -c k=v push`). */
export const GLOBAL_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
]);

/**
 * git's own subcommands an agent may use. Anything else — an alias in particular, which can run any
 * command or a push in disguise — is refused (ADR 0009).
 */
export const KNOWN_SUBCOMMANDS = new Set([
  "add",
  "am",
  "apply",
  "bisect",
  "blame",
  "branch",
  "cat-file",
  "check-ignore",
  "checkout",
  "cherry",
  "cherry-pick",
  "clean",
  "clone",
  "commit",
  "config",
  "describe",
  "diff",
  "fetch",
  "for-each-ref",
  "format-patch",
  "grep",
  "help",
  "init",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "merge",
  "merge-base",
  "mv",
  "notes",
  "pull",
  "push",
  "range-diff",
  "rebase",
  "reflog",
  "remote",
  "reset",
  "restore",
  "rev-list",
  "rev-parse",
  "revert",
  "rm",
  "shortlog",
  "show",
  "show-ref",
  "sparse-checkout",
  "stash",
  "status",
  "submodule",
  "switch",
  "symbolic-ref",
  "tag",
  "version",
  "whatchanged",
  "worktree",
]);

/** `git -c key=value` / `git config key value` keys that cannot run code, reach the network or touch hooks. */
export const SAFE_CONFIG =
  /^(user\.(name|email)|color\.[a-z.]+|advice\.[a-z.]+|core\.(quotepath|autocrlf|safecrlf)|init\.defaultbranch|commit\.gpgsign|tag\.gpgsign|log\.[a-z.]+|diff\.(renames|algorithm|context)|merge\.conflictstyle|pull\.(rebase|ff)|push\.autosetupremote|gc\.auto|i18n\.[a-z.]+|column\.[a-z.]+|status\.[a-z.]+|rebase\.autosquash|fetch\.prune)$/i;

/** Settings that are safe only with a no-op value (`true` or `:`), e.g. to continue a rebase. */
export const EDITOR_CONFIG = /^(core\.editor|sequence\.editor)$/i;
export const NOOP_EDITOR = /^(true|:)$/;

/** Global options that point git at another repository or other programs. */
export const ALT_REPO = new Set(["--git-dir", "--work-tree", "--exec-path", "--namespace"]);

/** `git push` options an agent may use (git also accepts abbreviations, so nothing else is allowed). */
export const PUSH_FLAGS = new Set([
  "-u",
  "--set-upstream",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "-n",
  "--dry-run",
  "--tags",
  "--follow-tags",
  "--no-follow-tags",
  "--progress",
  "--no-progress",
  "--porcelain",
  "--atomic",
  "--no-atomic",
  "--no-signed",
  "--thin",
  "--no-thin",
  "-4",
  "--ipv4",
  "-6",
  "--ipv6",
]);

export type PushRule =
  "force-push" | "default-branch-push" | "ref-deletion" | "unknown-push-target";

/** Long push options that are refused; their abbreviations are caught by prefix. */
export const PUSH_DANGEROUS: readonly (readonly [string, PushRule])[] = [
  ["--force", "force-push"],
  ["--force-with-lease", "force-push"],
  ["--force-if-includes", "force-push"],
  ["--mirror", "default-branch-push"],
  ["--all", "default-branch-push"],
  ["--branches", "default-branch-push"],
  ["--delete", "ref-deletion"],
  ["--prune", "ref-deletion"],
  ["--repo", "unknown-push-target"],
  ["--receive-pack", "unknown-push-target"],
  ["--exec", "unknown-push-target"],
];

/** `git config` options that only read. */
export const CONFIG_READ = new Set([
  "--get",
  "--get-all",
  "--get-regexp",
  "--list",
  "-l",
  "--show-origin",
  "--show-scope",
  "--name-only",
]);
