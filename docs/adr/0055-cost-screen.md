# ADR 0055: The Cost screen — rows per model, the daily chart, estimate vs actual

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-09 (docs/plans/p3-09-cost-settings.md)

## Context

§1.14 and §1.15 give the Cost screen: today's spend, spend per milestone, per agent and per model, budget
bars that warn at 80 % and pause at 100 %, and estimate vs actual. The `costs` projection (ADR 0032 §4)
keeps rows per agent, task, UTC day and project, but none per model, and no row per milestone. Neither
spec says how far back the chart reaches or what "estimate" is compared with.

## Decision

1. **Rows per model.** `costsProjection` also adds each `usage.recorded` to a `model:<model>` row
   (`CostRow.kind` gains `"model"`). The projection's version goes from 1 to 2, so its snapshot is
   rebuilt from the event log on the next start (ADR 0048); no event changes.
2. **Per milestone is read, not stored.** The screen adds each task's row to its task's milestone, in
   plan order. Usage outside a task (the lead planning) stays in the agent, model, day and project rows
   only.
3. **The chart** shows the last 14 UTC days (the budget day, ADR 0032), API spend and subscription use
   at API prices stacked, drawn with Recharts 3.11.3 (MIT; §1.20 lists Recharts; its dependencies are
   MIT, ISC, BSD-3-Clause and 0BSD). SVG cannot read CSS variables, so the colours are read from the
   theme tokens when the theme changes. Bars do not animate. A text label gives the total for screen
   readers.
4. **Budgets** come from the project settings (`limits.dailyBudgetUsd`, `limits.projectBudgetUsd`);
   only API spend counts, as in the budget check itself. The bar is the shared `Meter` with `warnAt
0.8`; a line says "80 % spent" or "spent: paused".
5. **Estimate vs actual** sets the newest approved team proposal's `estimate.tokensByMilestone`
   (low / medium / high, in plan order) beside the tokens each milestone has used. The proposal gives
   levels, not numbers, so no ratio is shown.

## Consequences

- The Cost screen is one lazy chunk; Recharts does not touch the first load.
- A model renamed by its provider shows as two rows; that is the truth of the log.
