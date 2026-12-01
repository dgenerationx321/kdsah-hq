# P1-04 `PreToolUse` guard engine (core) + hook decisions (daemon)

Spec: full-project.md §1.8 (`PreToolUse`: file scope from the task's `files` + locks, lead cannot write
code, no push to the default branch, no force push, no reading secret files, network check for web
tools, command denylist in Lite mode), §1.11 (default branch protected three ways), §1.12 (locks),
§1.13 (writing outside the task, pushing to the default branch, prompt injection), §2.3 (hook route),
CLAUDE.md "enforce permissions in code". Phase plan: docs/plans/phase-1.md P1-04.
Goal: every tool call an agent makes is checked by pure, table-tested rules before it runs, and the
answer reaches each CLI in the exact format it enforces.
Branch: `feat/p1-pretooluse`
Status: In review (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-05.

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
