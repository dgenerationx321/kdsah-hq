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
- Every commit message ends with the trailer `HQ-Task: <task-id>`; HQ sets your author identity.
- One task = one pull request. Do not mix other work into it.
- Never commit secrets, `.env` files, build output or HQ's generated files (they are git-excluded).
- Keep the branch up to date by merging the default branch into it, never by rebasing pushed work.

## Procedure

1. `git fetch`; create or check out your task branch from the latest default branch.
2. Make small, focused commits that each build; message: imperative summary, a blank line, details if
   needed, then `HQ-Task: <task-id>`.
3. Before pushing, run the project's checks (lint, typecheck, test, build) and fix what fails.
4. `git push -u origin <branch>`; then open one pull request titled `<task-id>: <task title>` with a body
   that links the task and summarises the change; write the handoff (`handoff-writing`).
5. After review feedback: push new commits to the same branch; the same PR updates.

## Template

```text
Add quantity edit to the cart page

Updates cartTotal() to round per line, as the spec asks.

HQ-Task: M2-T07
```

## Expected HQ rejections

- "Pushing to the default branch … is not allowed" → push your task branch and open a PR.
- "Force-pushing … is not allowed" → add a new commit instead of rewriting.
- "… has no HQ-Task trailer" → amend only unpushed commits, or add a commit with the trailer.
- "Branch name does not match …" → use the branch HQ gave you.
- "A secret was found in …" → remove it and use `request_access` for the secret's name.
