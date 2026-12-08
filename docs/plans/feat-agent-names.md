# Agent names: the lead is Deepak, others vary per project (ADR 0071)

Status: Done (PR #102, merged 2026-12-08) · Branch: `feat/agent-names`

The user's choice in the first local run: a fixed, standard lead name ("Deepak") and varied names for the
other agents, so teams do not feel scripted.

- `core/scheduler/hiring.ts`: `LEAD_NAME`, `namesFor(seed)` (seeded shuffle of HQ's list), `nameSeed` in
  `HiringInput`; the lead takes `LEAD_NAME`.
- `daemon/agents/hiring.ts`: seeds with the project id.
- Tests: core (lead name, per-project order, stable, team hires follow it), daemon hiring test reads the
  project's order.

Checks: lint, typecheck, unit, scenario.
