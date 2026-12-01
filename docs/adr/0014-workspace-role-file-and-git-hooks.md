# ADR 0014: Workspace role file and git hooks

Date: 2026-12-02 · Status: Accepted (revised after the independent review of PR #25) · Phase plan:
docs/plans/phase-1.md (P1-07)

## Context

§2.6 lists the generated files of an agent clone (a `CLAUDE.md`/`AGENTS.md` role file — or
`.kdsah-hq-role.md` plus an include line appended to the repo's own file — `info/exclude`, `pre-push`
and `pre-commit`), and §1.11 sets the commit author (`Meera (KDSah-HQ)`) and the `HQ-Task:` trailer.

Building and reviewing them showed:

- **Any change to a file git tracks breaks the clone.** Appending the include line to a tracked
  `CLAUDE.md` (hidden with `skip-worktree`) makes `git merge`, `pull`, `switch` and `checkout` abort as
  soon as upstream edits that file ("local changes would be overwritten"); `git stash` cannot help.
  A generated, untracked root `CLAUDE.md` has the same problem once upstream adds one. KDSah-HQ's own
  repo tracks a `CLAUDE.md` that changes often.
- The trailer and identity need a `commit-msg` hook and an identity check; cherry-pick, am, revert and
  rebase create commits without running pre-commit or commit-msg.
- The user's global git config (`core.hooksPath`, signing) would silence the hooks or sign agent
  commits with the user's key.

## Decision

1. **The role file is always `.kdsah-hq-role.md`** at the workspace root, excluded from git. HQ never
   creates or changes `CLAUDE.md`, `AGENTS.md` or any file git may track. Each agent adapter makes its
   CLI read the role file next to the repo's own instructions (Claude Code: appended to its system
   prompt; Codex: its instructions-file setting) — built in P1-08 and P1-09.
2. `AgentAdapter` gains `generatedFiles: readonly string[]` (workspace-relative, listed in the exclude
   block, which is replaced on every start; the user's lines are kept).
3. **Hooks:** `pre-commit` (task branch, HQ's author identity, secrets in added lines, newly added
   secret files) and `commit-msg` (`HQ-Task` trailer from the branch) give early feedback; **`pre-push` is
   the gate**: besides refs (default branch, deletions, tags, force pushes, foreign or misnamed
   branches) it re-checks every commit the push adds to the remote (author, trailer, secrets). A line
   carrying `kdsah-hq:allow-secret` is a deliberate fake and is not reported. `#!/bin/sh` shims run one
   Node runner from `@kdsah-hq/adapters-git`; settings in `.git/kdsah-hq/hooks.json` (found through the
   common git dir, so linked worktrees work); everything fails closed and is rewritten on every start.
4. **Local git config** on every start: `core.hooksPath` = the clone's own `.git/hooks`, HQ's
   `user.name`/`user.email` (`<agent>+<project>@kdsah-hq.invalid`), `commit.gpgsign` and `tag.gpgsign`
   off.

## Consequences

- No generated file can ever block a merge, pull or branch switch in an agent clone.
- A repo whose install step rewrites `core.hooksPath` (husky) silences the hooks until the next start;
  provider protection and the `PreToolUse` guard still hold (three layers, §1.11).
- Merge commits are not re-scanned at push time (only the commits they bring in that the remote lacks).

## Spec sections changed

§2.2 (`AgentAdapter.generatedFiles`), §2.6 (role file `.kdsah-hq-role.md` read via the CLI; hooks list;
local git identity).
