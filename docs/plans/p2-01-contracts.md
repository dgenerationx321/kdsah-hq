# P2-01 Contracts

Spec: full-project.md §1.5, §1.9, §1.10, §1.10.1, §1.14, §2.4, §2.6; ADR 0025.
Goal: every schema Phase 2 builds on — the lead's draft plan, planner tool inputs, skills, lock file,
stack registry, prices and Autopilot limits — validated at the boundary, with tests.
Branch: `feat/p2-contracts`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P2-02.

## Design (ADR 0025)

- `shared/events/plan.ts`: `plan.milestone.drafted`, `plan.milestone.removed`, `plan.task.drafted`,
  `plan.task.revised`, `plan.task.removed`; `task.created` gains optional `implements` and
  `sizeReason`, `plan.created` a milestone `goal`.
- `shared/plan-fields.ts`: field schemas shared by the planner tools and the plan events.
- `shared/mcp.ts`: `createMilestone`, `updateTask`; `createTask` gains `implements`, `sizeReason`.
- `shared/config`: `skills.ts` (frontmatter, `skills-lock.json`), `stack-registry.ts`, `prices.ts`;
  `project.json` limits: `projectBudgetUsd`, `maxAgents`, `allowedOnDemandRoles`.
- `core/projections/plan-draft.ts`: `draftMilestones`, `draftTasks` (approved parts leave the draft).
- Phase plan `docs/plans/phase-2.md` (with the user's input-depth and senior-lead decisions);
  open questions OQ-15 accepted, OQ-17, OQ-18 added.

## Tests

- Event catalogue includes the ADR 0025 types; fixtures for each.
- Draft projections: draft, revise, remove; approval empties the draft; illegal moves refused.
- Tool inputs: create_milestone, create_task `implements`/`sizeReason`, update_task.
- Config: skill frontmatter, lock pins (SHA, hash), registry entry, prices, project.json defaults.
