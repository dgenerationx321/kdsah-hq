# P1-04 `PreToolUse` guard engine (core) + hook decisions (daemon)

Spec: full-project.md §1.8 (`PreToolUse`: file scope from the task's `files` + locks, lead cannot write
code, no push to the default branch, no force push, no reading secret files, network check for web
tools, command denylist in Lite mode), §1.11 (default branch protected three ways), §1.12 (locks),
§1.13 (writing outside the task, pushing to the default branch, prompt injection), §2.3 (hook route),
CLAUDE.md "enforce permissions in code". Phase plan: docs/plans/phase-1.md P1-04.
Goal: every tool call an agent makes is checked by pure, table-tested rules before it runs, and the
answer reaches each CLI in the exact format it enforces.
Branch: `feat/p1-pretooluse`
Status: Done (merged, PR #20; 4-OS CI green)
Stopped at / next step: merged; OQ-13 answered (paired-browser approvals → P1-17); P1-05 next.

## External facts (checked 2026-12-01, official docs)

- Claude Code and Codex both deny a call with stdout JSON
  `{ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny",
"permissionDecisionReason": "…" } }`; a deny holds even in bypass-permission modes.
- "Allow" is **empty output** (Codex rejects a bare `allow`). Exit codes are not used: Windows hosts
  turn exit 2 into 1, and Codex fails open on errors and timeouts — so HQ's hooks are one layer of
  three (git hooks P1-07, sandbox P1-11/12), never the only one.
- Tool names: Claude Code `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Read`, `Bash`, `WebFetch`,
  `WebSearch`, `Glob`, `Grep`; Codex `apply_patch`, `shell`/`Bash` with `tool_input.command`.

## Design

- **core `guards/` (pure):**
  - `normaliseToolCall(cli, toolName, toolInput, cwd) → ToolCall` — `{ kind: write | read | shell |
web | other, paths[], command?, url? }`; Codex `apply_patch` patches are parsed for every
    `*** Add/Update/Delete/Move File:` path.
  - `evaluatePreToolUse(ctx, call) → { decision: allow | deny, rule, reason }` with `ctx` = agent
    (role, id), current task (files, shared), locks held by others, default branch, workspace root,
    sandbox mode, effective domain allowlist (P1-10 supplies it; until then the base layer only).
  - Rules, first deny wins, each with an id recorded on `tool.used`:
    `lead-no-write`, `no-task-no-write`, `file-scope`, `locked-by-other`, `outside-workspace`,
    `secret-file-read`, `default-branch-push`, `force-push`, `ref-deletion`, `network`,
    `lite-denylist`, `unparsed-command`.
  - Paths: resolved against the workspace, normalised (`./`, `..`, duplicate separators, Windows
    case-insensitivity, `\\`), anything escaping the workspace denied; globs matched with picomatch.
  - Shell: a small tokenizer (quotes, escapes, `&&`, `||`, `;`, `|`, `$(…)`, backticks, env-prefix
    `A=b cmd`, `sh -c "…"` / `bash -c` recursion). Every sub-command is checked; anything the tokenizer
    cannot parse with certainty is **denied** (`unparsed-command`), never guessed.
  - git: `push` to the default branch in any spelling (`origin main`, `HEAD:main`, `+main`,
    `refs/heads/main`, `--all`, `--mirror`), `--force`/`-f`/`--force-with-lease`/`+refspec`,
    `--delete`/`:ref`; `git -c` / `-C` prefixes handled.
  - Secret files: `.env*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `.netrc`, `.git-credentials`,
    keychain/credential folders — for reads and for shell commands that name them.
  - Lite denylist: commands that leave the sandbox or tamper with HQ (`sudo`, `ssh`, `scp`, `nc`,
    `curl|wget` to non-allowlisted hosts, editing `.git/hooks`, `git config core.hooksPath`, …).
- **daemon:** the hook route builds `ctx` from projections and returns the deny JSON; every decision
  becomes `tool.used { decision, rule }` (ADR 0007 fields) for the timeline and the audit view.
- **Dependency:** `picomatch` 4.x (MIT), pinned — exact glob semantics for task `files`.

## Tests

Table-driven per rule (allow + deny + bypass attempts), tokenizer tests (including nested `sh -c`),
`apply_patch` parsing, Windows path cases, route tests for both CLIs' payload shapes, a property test
that no command containing `push … main` ever passes regardless of quoting.

## Results

Core guard engine (`core/guards`: paths, shell reader, git analysis, tool-call normaliser, rules) and the base allowlist layer (`core/network/base.ts`); daemon `hooks/pretooluse.ts` builds the context from projections and answers in the CLI deny format. Rule set and the additions beyond §1.8 are in ADR 0009. Tests: 86 guard tests (table-driven per rule, bypass spellings, a fast-check property that no default-branch push passes however it is wrapped), route tests for Claude Code and Codex payloads.

## Review fixes (adversarial review: 11 confirmed bypasses — all fixed)

Every input from the review is a regression case in `rules.test.ts` (160+ cases plus a property test
that wraps a default-branch push 10 ways). Fixes, by finding:

1. Implicit pushes (`git push`, `git push origin HEAD`, after `checkout main` or `--set-upstream-to`)
   are judged against the clone's real current branch and upstream (read by the daemon); a branch
   switch in the same line makes them unknown → refused.
2. Unquoted brace/glob refspecs are refused (`HEAD:{main,feat}`).
3. git is allowlisted: known subcommands (no aliases), safe `-c`/`git config` keys only, no
   `--config-env`, no remote changes, fetch from origin only; dangerous variable assignments and
   `export` refused (`GIT_*`, `PATH`, `LD_*`…).
4. `<`/`>` are operators anywhere (`echo x>.git/hooks/pre-push`).
5. `-nm` and `--no-veri…` prefixes are hook bypasses; `rebase`/`am`/`cherry-pick --no-verify` too.
6. `~`, `$HOME` expanded, `~user` refused, `cd` followed, Git Bash `/c/…` mapped; HQ's folder
   refused for every spelling.
7. `apply_patch` through the shell (argv or heredoc) is checked as writes.
8. Globs outside the workspace that could match secrets, `for` word lists, recursive searches reaching
   the home or HQ's folder (Grep tool included) are refused.
9. IPv6/IP literals and dotless hosts handled; `::ffff:127.0.0.1` is local (daemon port refused).
10. Case-insensitive names and programs on Windows/macOS; `\?\`, UNC, trailing dots, `::$DATA`.
11. More shell writes: `chmod`, `-t`, `dd of=`, `--in-place`, `tar x`/`unzip`, `git checkout|restore
-- path`, interpreter code naming HQ-managed files.

Also: `env -S`, `setsid`, `watch`, `find -exec` unwrapped; `| bash`, `bash -s`, `bash < f` refused;
scripts only from the workspace; `trap`/`coproc`/`$'…'` refused; `curl --resolve/-K/-x`, `wget -i`
refused; package-manager URLs checked. False positives fixed: in-workspace `.env` reads and text
mentioning secrets allowed, `rm -rf node_modules dist` allowed, macOS/Git Bash `/tmp` allowed, Codex
`exec_command {cmd}` / `local_shell {action.command}` read. Files split to stay under ~300 lines.

## Second adversarial review (15 bypass groups, 10 false positives — fixed or documented)

All confirmed inputs are regression cases in `regressions.test.ts`; the daemon resolves Read/Write
paths through links (test with real junctions/symlinks, mutation-checked). Fixed: `cd` that fails or
runs in a subshell (every folder the line visits is checked), `cd -`/`pushd ±N`/`CDPATH`; links (both
ends of `ln` judged as writes, daemon realpath); `/proc` links, macOS data volume, 8.3 names, volume
GUIDs; `eval` behind wrappers; substitutions inside `$((…))`; `xargs` arguments; wrapper options by
exact table (unknown options refused); package runners unwrapped (`pnpm exec`, `npx -c`, `uv run`,
`cross-env`…); `tmux`/`script`/`strace` (Lite); `git rebase -x`, `bisect run`, `submodule foreach`,
`grep -O`; `EDITOR`/`PAGER`/proxy/registry variables; push options by exact list (git accepts
abbreviations) and `*` refspecs; values glued to flags (`-d@file`); variables set on the line
expanded; more credential files; `sed w/e`, `find -delete`, `patch`, `git apply`, `checkout <rev>
<path>`, `clean -x`, `stash --all`; curl URL patterns and unparsable URLs; `--registry`/`--index-url`;
`--git-dir`/`--exec-path`; Codex `workdir` and `write_stdin`; interactive shells and REPLs.
False positives fixed: curl `-H`/`-i`, single-quoted `$` (`grep 'TODO$'`), `sed -i -e`, BSD
`sed -i ''`, `perl -pi -e`, `GIT_EDITOR=true`/`core.editor=true`, safe `NODE_OPTIONS`, `PATH` additions
inside the workspace or tool folders, sourcing tool setup scripts (`~/.nvm/nvm.sh`).

**Design limit (documented in ADR 0009, product question OQ-13):** code a program runs by itself
(`node -e "…execSync(…)"`, build scripts, tests) cannot be read by any command guard. The guard is the
first of three layers; the default branch's real guarantee is provider branch protection, and secrets
and network are hard boundaries only in sbx mode. In Lite mode an agent shares the user's OS account
and could read HQ's local token — OQ-13 asks how far HQ should go to close that.
