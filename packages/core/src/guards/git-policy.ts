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
  /^(user\.(name|email)|color\.[a-z.]+|advice\.[a-z.]+|core\.(pager|quotepath|autocrlf|safecrlf)|init\.defaultbranch|commit\.gpgsign|tag\.gpgsign|log\.[a-z.]+|diff\.(renames|algorithm|context)|merge\.conflictstyle|pull\.(rebase|ff)|push\.autosetupremote|gc\.auto|i18n\.[a-z.]+|column\.[a-z.]+|status\.[a-z.]+|rebase\.autosquash|fetch\.prune)$/i;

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
