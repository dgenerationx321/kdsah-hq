# P2-08b Plan change for approved tasks

Spec: full-project.md §1.9, §2.4; ADR 0025 §5, ADR 0035, ADR 0036.
Goal: the lead can change or cancel an approved task that has not started; the change waits for the
plan-change approval (the next `propose_team`), the task is held meanwhile, and approval applies it.
Branch: `feat/p2-plan-change`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Steps

1. `shared`: `TaskChangesSchema`, `plan.change.drafted`, `plan.cancel.drafted`, `task.revised`;
   `PlanChangeRow`; `TaskRow` keeps `implements` and `sizeReason`.
2. `core`: `planChanges` projection; `tasks` applies `task.revised` (v2); `reviseTask` drafts changes
   for approved `todo` tasks; `validatePlan` checks them as applied; scheduler `held`; approval emits
   `task.revised` / cancellation and lists the changes on the team item.
3. `daemon`: scheduler hold, planner and team state, `read_plan` shows pending changes.
4. Tests: core (`plan-change.test.ts`), daemon over Team MCP.
5. ADR 0036, spec, lead-planning skill, changeset.
