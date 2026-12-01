# ADR 0014: Workspace role file and git hooks

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-07)

## Context

§2.6 lists the generated files of an agent clone (role file, `info/exclude`, `pre-push` and
`pre-commit`), and §1.11 sets the commit author (`Meera (KDSah-HQ)`) and the `HQ-Task:` trailer. Building
them showed gaps the spec leaves open:

- Which role file a CLI reads, and which files an adapter generates, are adapter facts; `AgentAdapter`
  has no way to say them.
- The trailer and the identity need a `commit-msg` hook and a commit-time identity check; the user's
  global git config (`core.hooksPath`, `commit.gpgsign`, signing key) would otherwise silence the hooks
  or sign agent commits with the user's key.
- §2.6's "a single include line is appended locally (and excluded from git)" cannot use
  `info/exclude` for a tracked file.

## Decision

1. `AgentAdapter` gains `roleFile: "CLAUDE.md" | "AGENTS.md"` and `generatedFiles: readonly string[]`
   (workspace-relative, listed in the exclude block).
2. Hooks: `pre-push` (default branch, deletions, tags, force pushes, foreign or misnamed branches),
   `pre-commit` (task branch, HQ's author identity, secret patterns and secret files) and `commit-msg`
   (`HQ-Task` trailer from the branch). They are `#!/bin/sh` shims running one Node runner from
   `@kdsah-hq/adapters-git`, with settings in `.git/kdsah-hq/hooks.json`; all rewritten on every start.
3. Local git config on every start: `core.hooksPath` = the clone's own `.git/hooks`, HQ's
   `user.name`/`user.email` (`<agent>+<project>@kdsah-hq.invalid`), `commit.gpgsign` and `tag.gpgsign`
   off.
4. When the clone tracks its own role file, the include line is kept out of commits with
   `git update-index --skip-worktree`; the line is marked and replaced on every start.

## Consequences

- A repo whose install step rewrites `core.hooksPath` (husky) silences the hooks until the next start;
  provider protection and the `PreToolUse` guard still hold (three layers, §1.11).
- A task cannot change the repo's own `CLAUDE.md`/`AGENTS.md` while HQ's include line is in it.

## Spec sections changed

§2.2 (`AgentAdapter.roleFile`, `generatedFiles`), §2.6 (hooks list: `commit-msg`; include line via
`skip-worktree`; local git identity).
