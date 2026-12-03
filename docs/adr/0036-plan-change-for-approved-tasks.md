# ADR 0036: Plan change for approved tasks

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-08b)

## Context

ADR 0025 §5 decided that changing an approved task that is still `todo` goes through the same
plan-change approval as the draft (Copilot asks, Autopilot within limits), recorded as `task.revised`,
and that dropping one is `task.status → cancelled`. ADR 0035 built that approval (the team item). Left
open: how the lead drafts such a change, what keeps the task from starting while the change waits, and
how validation sees it.

## Decision

1. **Drafting:** `update_task` on an approved `todo` task records `plan.change.drafted { taskId,
changes, reason }` (later calls merge their fields) or, with `remove`, `plan.cancel.drafted { taskId,
reason }`. A task that has left `todo` is refused ("only tasks that have not started can change");
   started work changes only through its PR and the gates.
2. **State:** a `planChanges` projection holds one pending change per task. It ends when approved
   (`task.revised`, or the task cancelled) or when its task leaves `todo` any other way (assigned,
   cancelled, blocked), so a stale change never applies.
3. **Hold:** the scheduler does not assign a task with a pending change (`held`), so the task the user
   approves a change to is still `todo` when the change applies.
4. **Validation:** `validatePlan` checks a changed task as the changed task (like a draft: needs, cycles,
   overlaps, size L), and a pending cancellation as cancelled — a task that needs it is reported ("…
   which this plan change cancels; change …'s needs too").
5. **Approval:** changes go through `propose_team` with the current team, like any plan change (ADR
   0035). The team item lists "Changes to approved tasks". Approval records `task.revised` for each
   change and `task.status todo → cancelled` (with the reason) for each cancellation. The draft is
   frozen while the proposal waits, as before.
6. **Event and row shape:** `task.revised { taskId, changes, reason }` uses the same field schemas as
   the draft (`TaskChangesSchema`). The `tasks` projection now keeps `implements` and `sizeReason`
   (version 2), so a revised L task keeps its reason.

## Consequences

- Every change to approved work is approved by the user (or Autopilot within limits) and in the log.
- A pending change delays its task until the decision; the lead sees it in `read_plan`.

## Spec sections changed

§1.5 (`plan.change.drafted`, `plan.cancel.drafted`, `task.revised`, `planChanges`), §2.4
(`update_task` on approved `todo` tasks).
