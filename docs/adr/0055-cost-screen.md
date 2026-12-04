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
   MIT, ISC, BSD-3-Clause and 0BSD). SVG cannot read CSS variables, so `useThemeTokens` reads the theme
   tokens as values, again whenever `data-theme` changes or the OS scheme flips while the theme follows
   the system; the tooltip uses the same tokens. Days read day-first ("5 Dec") in both languages. Bars
   and tooltip do not move. The chart is hidden from screen readers (Recharts' keyboard layer is off)
   and a visually hidden table gives every day's figures instead.
4. **Budgets** come from the project settings (`limits.dailyBudgetUsd`, `limits.projectBudgetUsd`);
   only API spend counts, as in the budget check itself. The bar is the shared `Meter` with `warnAt
0.8`; a line says "80 % spent" or "spent", and for the daily budget that the pause also ends with
   the UTC day.
5. **Breakdowns** show API spend, then subscription use at API prices, and no money figure for tokens
   of a model with no known price. Each bar is sized by the measure the list is sorted by (spend, or
   tokens when nothing is priced).
6. **Estimate vs actual.** A later proposal estimates only its own draft milestones (ADR 0035 §1), so
   the estimate is matched to the milestones each approval created: the `teamProposals` projection
   (version 2) records the id of `team.approved`, and the `plan.created` appended right after it in the
   same batch gives that proposal its `milestoneIds`, in the order of `estimate.tokensByMilestone`.
   The proposal gives levels (low / medium / high), not numbers, so no ratio is shown.

## Consequences

- The Cost screen is one lazy chunk; Recharts does not touch the first load.
- A model renamed by its provider shows as two rows; that is the truth of the log.
