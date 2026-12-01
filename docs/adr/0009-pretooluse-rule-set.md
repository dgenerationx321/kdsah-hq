# ADR 0009: The `PreToolUse` rule set

Date: 2026-12-01 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-04)

## Context

§1.8 lists what `PreToolUse` enforces: file scope from the task's `files` plus locks, the lead cannot
write code, no push to the default branch, no force push, no reading secret files, a network check for
web tools, and a command denylist in Lite mode. Building it surfaced gaps that the §1.13 threat model
("no agent ever holds the power to do lasting damage on its own") requires closing, and the two agent
CLIs have enforcement details that decide how the answer is given.

## Decision

1. The rules are pure functions in `core/guards` (`evaluatePreToolUse`), with one id each, recorded on
   `tool.used { decision: denied, rule }`:
   `file-scope`, `locked-by-other`, `lead-no-write` (§1.8), `default-branch-push`, `force-push`
   (§1.8, §1.11), `secret-file` (§1.8), `network` (§1.7), `lite-denylist` (§1.6) — and, added here:
   - `no-task-no-write`: a worker without a current task changes no files.
   - `outside-workspace`: writes stay inside the agent's clone (shell scratch files may go to the OS
     temp folder).
   - `protected-config`: HQ's generated files (`.git/`, `.claude/`, `.codex/`, `.agents/`, `.mcp.json`,
     the role file) are not agent-editable — editing them could switch the hooks off.
   - `hook-bypass`: `--no-verify` and changing `core.hooksPath` would skip the clone's git hooks, the
     second enforcement layer.
   - `ref-deletion`: deleting remote branches.
   - `hq-home`: HQ's own folder (`~/.kdsah-hq`, which holds the daemon's local token and the databases)
     is not readable, except the agent's own workspace.
   - `hq-api`: agents reach HQ through MCP and hooks only, not the daemon's HTTP API.
   - `unknown-push-target`, `unparsed-command`: a push target or a command HQ cannot read with
     certainty (variables, `eval`, `case`, functions, unbalanced quotes) is refused, never guessed.
   - `git-config`: git is used through an allowlist — known subcommands only (an alias can run any
     command or hide a push), `git -c` and `git config` writes limited to safe keys (name, colour,
     display), no remote changes, no `--config-env`, fetches only from the project remote.
   - `env-override`: assignments or `export` of variables that change what commands do (`GIT_*`,
     `LD_*`, `DYLD_*`, `PATH`, `BASH_ENV`, `NODE_OPTIONS`, `HOME`, …) are refused.
2. Shell commands are read by a conservative tokenizer that follows `$(…)`, backticks, `<(…)`,
   heredocs (bodies kept, for `apply_patch` through the shell), `sh -c`/`-lc`, `env -S` and
   `find -exec`; strips wrappers (`env`, `sudo`, `nohup`, `setsid`, `watch`…) but keeps assignments;
   treats `<`/`>` as operators wherever they appear; reports unquoted globs and braces (never expanded:
   a globbed push target is refused, a glob outside the workspace that could match a secret or HQ's
   folder is refused); follows `cd` within the line; and treats a branch switch as making the current
   branch unknown. `git push` without a refspec is judged against the clone's real current branch and
   upstream, which the daemon reads before deciding.
3. Secrets are judged by location: a fresh clone holds only committed files, so reading inside the
   workspace is free; outside it, credential files and folders, HQ's folder and recursive searches that
   would reach the home folder or HQ's folder are refused. Generated folders (`node_modules`, `dist`,
   `.next`, `coverage`…) may be cleared. A script file runs only from the agent's workspace (like an
   npm script); a shell reading commands from its input is refused. Windows spellings (`\\?\`, UNC,
   Git Bash `/c/…`, trailing dots, `::$DATA`) are normalised and names compared case-insensitively
   where the file system does; IPv6 and IP literals, dotless hosts and request-redirecting flags
   (`--resolve`, `-K`, `-i`…) are handled in the network check.
4. The answer is the stdout JSON both CLIs enforce (`hookSpecificOutput.permissionDecision: "deny"` with
   a plain reason); "allow" is an empty answer. Exit codes are never used (Windows hosts change them;
   Codex fails open on errors), which is why the git hooks (P1-07) and the sandbox (P1-11/12) remain
   the second and third layers.
5. The network check uses the base allowlist layer (§1.7: the CLI's AI provider, the git host, package
   registries) until P1-10 adds the stack, role, project and grant layers.

## Consequences

- A refusal always tells the agent what to do instead (`request_access`, push the task branch, ask the
  lead to widen the task), so agents can correct themselves.
- Shell writes are checked best effort (redirections, common file commands, `dd`, `-t`, archives, git
  checkout/restore, interpreter code naming HQ-managed files); code run by an interpreter or a build
  script can still write anywhere the OS allows, so P1-07 keeps the git hooks outside the workspace
  (read-only, via `core.hooksPath`) and the commit-time check
  in the clone's git hooks (P1-07) covers what a shell can hide.

## Spec sections changed

§1.8 (`PreToolUse` row references this rule set).
