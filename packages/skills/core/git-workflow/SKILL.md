---
name: git-workflow
description: Use whenever you change code in a KDSah-HQ workspace — branches, commits, pushes and pull requests the way HQ and its git hooks expect.
---

# Git workflow in a KDSah-HQ workspace

Your workspace is your own clone. Code reaches the default branch only through a pull request (merge
request on GitLab) that the user merges. HQ's git hooks and guard enforce the rules below.

## Hard rules

- Work on your task's branch only: `<your-agent-id>/<task-id>-<slug>` (HQ gives it in `get_my_task`).
- Never push to the default branch and never force-push or rewrite pushed commits — add new commits.
- Every commit message ends with the trailer `HQ-Task: <task-id>`; HQ sets your author identity — never
  change `user.name` or `user.email`.
- One task = one pull request, titled `[<task-id>] <task title>` — HQ links the PR to its task by that
  `[M2-T07]` prefix, so a PR without it never reaches checks or gates.
- Never commit secrets, `.env` files, build output or HQ's generated files (they are git-excluded).
- Keep the branch up to date by merging the default branch into it, never by rebasing pushed work.

## Procedure

1. `git fetch`; create or check out your task branch from the latest default branch.
2. Make small, focused commits that each build; message: imperative summary, a blank line, details if
   needed, then `HQ-Task: <task-id>`.
3. Before pushing, run the project's checks (lint, typecheck, test, build) and fix what fails.
4. `git push -u origin <branch>`; then call `open_pr` with your task id, the task title and a body that
   summarises the change — HQ opens the pull request (`[<task-id>] <task title>`) from your branch; you
   hold no GitHub or GitLab token, so do not try `gh` or `glab`. Write the handoff (`handoff-writing`).
5. After review feedback: push new commits to the same branch; the same PR updates.

## Template

```text
Add quantity edit to the cart page

Updates cartTotal() to round per line, as the spec asks.

HQ-Task: M2-T07
```

PR title: `[M2-T07] Add quantity edit to the cart page`

## Expected HQ rejections

- "Pushing to the default branch (…) is not allowed; open a pull request from your task branch." →
  push your task branch and open a PR. (Before the push runs: "This would push to …; code reaches it only
  through a pull request".)
- "Force-pushing … is not allowed; add new commits instead of rewriting." / "Force pushes are not
  allowed; push a new commit instead" → add a new commit instead of rewriting.
- "… has no "HQ-Task: …" trailer" → the commit was made without the trailer (cherry-pick, am or rebase);
  make a new commit with it.
- "… is authored by …, not …" → you changed the identity; restore it and re-commit.
- "… is not a task branch; use …" / "… belongs to another agent; use …" → use the branch HQ gave you.
- "the changes contain what looks like a …" / "… holds secrets by convention and must not be committed."
  → remove the secret and use `request_access` for its name. A deliberate fake in a test can carry the
  comment `kdsah-hq:allow-secret` on the same line.
