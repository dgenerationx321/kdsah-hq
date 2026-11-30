# P0-08 Git runner + `LocalBareGitProvider` test double

Spec: full-project.md §1.11 (GitProvider interface, branch/PR rules, PR title `[M1-T01] …`), §2.2
(ports), §2.8 (integration tests on a local bare git remote). Phase plan: docs/plans/phase-0.md → P0-08
(OQ-3 → ADR 0001).
Goal: a `GitProvider` over a local bare repository, so the Phase 0 gate can open, list, merge and
revert pull requests with real git and no network, on every OS.
Branch: `feat/p0-local-git`
Status: In review (autonomous mode)
Stopped at / next step: implemented; PR open, review + CI, then merge. Next: P0-09 agent tokens, hooks, thin Team MCP.

## Design

**ADR 0001 — test-only kinds.** `GitProvider.kind` becomes `GitProviderKind | "local"` and
`AgentAdapter.id` becomes `AgentCli | "fake"` at the **port** level only. `project.json`, events and
team files keep `github | gitlab` and `claude-code | codex`, so a test kind can never be configured or
stored. The local provider and (P0-10) the fake agent are exported only from `testing` subpaths and
never wired by `daemon/main.ts`.

**`runGit`** already exists (P0-06: no shell, scrubbed `GIT_*` env, no prompts, credentials redacted).

**`LocalBareGitProvider`** (`adapters-git/src/local/`), constructed with the bare repo path:

- PR store: `<bare>/kdsah-prs.json` (`{ version: 1, next, prs: PR[] }`), zod-validated on read,
  written atomically (temp + rename). The fake agent (one process) creates PRs while the daemon
  (another process) lists and merges them, so every read-modify-write holds `<bare>/kdsah-prs.lock`
  (exclusive create, short retries, stale after 30 s).
- `createPullRequest({ branch, title, body })`: the branch must exist on the remote; head = its SHA;
  an open PR for the same branch → `CONFLICT` (as `gh pr create` refuses a duplicate).
- `listPullRequests(since?)`: refreshes `headSha` of open PRs from the remote refs (a new push moves
  `updatedAt`), returns PRs updated after `since`.
- `merge(n)`: open PR only (`PR_NOT_OPEN` otherwise). In a temp clone: checkout the default branch,
  `merge --no-ff origin/<branch>` with message `Merge pull request #n from <branch>`, push. A conflict →
  `CONFLICT` with a fix; the remote is untouched. Records `mergeSha`.
- `revert(n)`: merged PR only. Temp clone: branch `revert-<n>` from default, `revert -m 1 <mergeSha>`,
  push, open PR `Revert "<title>"`.
- `checkAccess` → can push, can open PRs, `protected: true`; `protectDefaultBranch` is a no-op (the
  local remote has no server-side protection; the pre-push hook arrives with Phase 1).
- `getReviews` → `[]`, `getChecks` → `{ state: "none" }`.
- Git identity for merge/revert commits: `KDSah-HQ <hq@kdsah-hq.local>` via `-c` flags, never global
  config.

**Fixtures** (`adapters-git/src/testing/`): `createBareRemote({ dir, defaultBranch })` creates the
bare repo with an initial README commit and returns its path; `cloneRemote` and `commitFile` helpers
for tests.

## Tests

Real git in temp folders (paths with spaces):

- create a PR for an unpushed branch → error; for a pushed branch → number 1, head SHA, open
- duplicate open PR for a branch → `CONFLICT`; list returns it; `since` filters
- a new push to the branch updates `headSha` and `updatedAt` on list
- merge → the default branch on the bare repo contains the commit and a merge commit; PR merged with
  `mergeSha`; merging again → `PR_NOT_OPEN`
- conflicting branch → `CONFLICT`, default branch unchanged
- revert → `revert-<n>` branch with the inverse change and a new open PR
- two processes creating PRs at the same time get distinct numbers (lock)
- a damaged store file → plain `CONFIG_INVALID`-style error

## Dependencies

| Package                     | Version | Licence | Why                                                                  |
| --------------------------- | ------- | ------- | -------------------------------------------------------------------- |
| zod (added to adapters-git) | 4.6.7   | MIT     | Validates the PR store file on every read (already pinned in shared) |

## Independent review (PR #10) — all 9 findings fixed

1. Any read failure of `kdsah-prs.json` (EACCES, EISDIR, Windows EBUSY during a rename) was treated as
   "missing", so the next write could wipe every PR → only `ENOENT` reads as empty; anything else is
   `STORAGE_FAILED`.
2. Stale-lock cleanup could delete a lock another process had just taken → the lock carries a random
   token, only its owner removes it, a stale lock is taken over by rename-aside-and-verify, and the
   holder refreshes it every 5 s so a long merge is never mistaken for a crash.
3. Every merge failure was reported as a conflict → only git's `CONFLICT` / "Automatic merge failed"
   (which git prints on **stdout** — `GitCommandError` now keeps stdout) becomes `CONFLICT`.
4. A second revert pushed a branch and failed with a raw error → a free branch name (`revert-<n>`,
   `revert-<n>-2`, …) is chosen before anything is pushed; a revert with nothing left to undo is a
   plain `CONFLICT`.
5. `merge` merged the branch tip, not the checked head → it merges exactly `headSha` and refuses if the
   branch moved since the PR was last listed.
6. Branch names read from the store were not re-validated → the store schema uses the same pattern.
7. The merge-commit test could never fail → it now checks for exactly two parents.
8. Plan said "Dependencies: None" although zod was added → listed above.
9. Raw zod/fs errors escaped the store → wrapped in `HqError`.

Also: errors now name the real git subcommand (`git merge failed`, not `git -c failed`).

Results: 23 adapters-git tests (provider 15), all four CI jobs green before the fixes.
