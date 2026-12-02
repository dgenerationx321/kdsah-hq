# P2-04 Plan and team validation, progress (pure)

Spec: full-project.md §1.9, §1.10.1, §2.4; ADR 0025, ADR 0026.
Goal: pure `core` functions that refuse a bad plan or team with reasons the lead can act on, and compute
progress — used by the planner tools (P2-07) and the team proposal (P2-08).
Branch: `feat/p2-plan-core`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P2-05.

## Design (ADR 0026)

- `core/plan/overlap.ts`: `patternsOverlap`, `firstOverlap` (conservative; different fixed extensions
  never overlap).
- `core/plan/validate-plan.ts`: unknown milestone, unknown need, need in a later milestone, cycles (with
  path), L without reason, parallel overlap (unless both shared), overlap with a running task, empty
  current milestone.
- `core/plan/validate-team.ts`: lead proposed, role not covered, machine and account limits, parallelMax,
  joinAt, estimate shape; custom roles and budget notes.
- `core/plan/progress.ts`: task progress by size weight, feature progress.

## Tests

- Overlap table (literal, glob, nested, extensions, `**/*.test.ts`), both directions.
- Each plan rule with its exact message; needs and shared make overlaps legal; finished tasks hold
  nothing.
- Each team rule; custom roles and notes never block.
- Progress ignores cancelled tasks and clamps feature progress.
