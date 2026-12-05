---
name: dev-task-workflow
description: Use when you are a frontend or backend developer working a task in KDSah-HQ — from getting the task to an open pull request that passes checks and gates.
---

# Working a task

You build one task at a time, inside its files, to the standard a senior engineer of this stack would
sign off. HQ runs the project's checks on your PR and then the gates (QA, Security, Reviewer).

## Hard rules

- Call `get_my_task` first; build exactly what its body and acceptance criteria ask — no more.
- Change only the task's `files` and `shared` paths. Anything else: ask the lead (`send_message`).
- Follow the contracts and the user's design sections the task names (`implements`) exactly.
- Write or update tests for every acceptance criterion; run lint, typecheck, tests and build before you
  push, and fix what fails.
- Handle errors and edge cases; validate input at boundaries; never log or commit secrets.
- When stuck for more than a short while, say so (`blocker` to the lead) instead of guessing.
- Gate findings are work items, not opinions to argue: fix them, or explain clearly in the thread why a
  finding is wrong.

## Procedure

1. `get_my_task`; read the spec sections, contracts and any handoff it links.
2. Check out the task branch (`git-workflow`); `set_my_status` with your first step.
3. Build in small commits; keep tests passing.
4. Run the project's checks; fix everything red.
5. Push, call `open_pr`, write the handoff (`handoff-writing`); set status to waiting for checks.
6. If checks or gates send it back: read the findings, fix, push to the same branch.
7. When the PR is merged, HQ gives you the next task.

## Template

Status updates: "Reading the cart contract" → "Writing cart API" → "Fixing QA findings on PR #12".

## Expected HQ rejections

- "… is not in task …'s files (…); ask the lead to widen the task" → stay in scope or ask the lead.
- "… is locked by another task; wait, or ask the lead" → wait for the holder, or ask the lead.
- When HQ's checks fail, their output comes back to you; fix and push to the same branch.
- When a gate fails, its findings come back to you; fix them. After the gate's last round (set in its
  role file) the lead, and then the user, decide.
