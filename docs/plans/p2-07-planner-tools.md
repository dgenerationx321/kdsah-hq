# P2-07 Planner tools

Spec: full-project.md §1.8, §1.10.1, §2.4; ADR 0025, 0026, 0027, 0034.
Goal: the lead drafts milestones and tasks over Team MCP; HQ numbers them, refuses bad calls with a plain
reason, and replies with the plan problems still open; `set_priority` orders approved work.
Branch: `feat/p2-planner-tools`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Steps

1. `taskNumbers` projection (highest task number per milestone, never lowered).
2. `core/plan/planner.ts` (pure): `draftMilestone`, `draftTask`, `reviseTask`, `prioritize`,
   `nextTaskId`, with unit tests over the real projections.
3. `create_milestone` gains `remove` + `reason` (ADR 0034).
4. Team MCP handlers for `create_milestone`, `create_task`, `update_task`, `set_priority`; full-schema
   input checks (`parseInput`); `read_plan` shows the lead its draft and problems.
5. Tests over real Team MCP (`mcp/planner.test.ts`).
6. Spec, lead-planning skill, ADR 0034, changeset.

## Not in this task

- Approval 2 and `plan.created` from the draft (P2-08, refuses while `validatePlan` reports problems).
- Changing approved `todo` tasks (plan-change approval, P2-08).
