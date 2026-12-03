# OQ-23 Revert merge item and hold

Spec: full-project.md §1.12; ADR 0033, ADR 0042; OQ-23 (answered).
Goal: a revert PR reaches the default branch through an ordinary merge item; the reverted task is not
assigned until it is merged; declining releases the task and tells the lead.
Branch: `feat/p2-revert-merge`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Steps

1. `shared`: `task.released`; `TaskRow.revertPr`.
2. `core`: tasks projection sets and clears the hold (v3); the scheduler skips held tasks.
3. `daemon`: the revert records the revert PR and opens its merge item; merging or declining it.
4. Tests: core (hold), daemon (the P2-14 revert flow now merges the revert and releases the task).
5. ADR 0042, spec, changeset.
