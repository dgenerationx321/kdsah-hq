# ADR 0042: The revert PR's merge item and the task's hold

Date: 2026-12-03 · Status: Accepted · OQ-23 (answered: the suggested default)

## Context

ADR 0033 opens a revert PR for a done task and puts the task back to `todo` (§1.12). OQ-23 asked how the
revert reaches the default branch and whether the task waits for it: rebuilt on a default branch that still
holds the bad change, the new PR would conflict with the revert. The user accepted the suggested default:
the revert PR is an ordinary merge item (approval 3), and the task stays `todo` but is not scheduled until
the revert PR is merged.

## Decision

1. **Revert:** together with `task.reverted` and `task.status reverted → todo`, HQ records the revert PR
   (`pr.opened`, not linked to the task) and opens a `merge` item for it (`ref: revert:<taskId>`). The
   task row keeps `revertPr` (tasks projection v3).
2. **Hold:** the scheduler never assigns a task with `revertPr`. `pr.merged` of that PR — from the merge
   item, or merged on the provider and seen by the PR reconcile — clears it.
3. **Approve** the revert's item: HQ merges the revert PR at the head the user confirmed (the passkey
   binds that head). HQ's checks do not run on a revert PR: it restores code that was already checked and
   merged. A head that changed since the revert was opened is refused.
4. **Decline** the revert's item: the revert PR stays open (the user may close it on the provider), the
   task is released (`task.released { taskId, reason }`) and goes back into the queue with its change still
   on the default branch, and the lead is told to agree with the user what to do.

## Consequences

- A reverted task is rebuilt only on top of the revert, so its new PR does not conflict with it.

## Spec sections changed

§1.5 (`task.released`), §1.12 (revert merge item and hold).
