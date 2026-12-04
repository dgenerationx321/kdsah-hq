# P3-09 Cost and Settings

Spec: full-project.md §1.14 (cost, budgets, estimate), §1.15 (Cost and Settings screens), §1.18
(settings), §1.19 (network, grants); ADR 0032 (usage and budgets), ADR 0043 (settings changes and the
passkey), OQ-24 (sandbox mode is machine-wide); docs/plans/phase-3.md P3-09.
Branch: `feat/p3-cost` (part A), `feat/p3-settings` (part B)
Status: In progress
Stopped at / next step: part A (Cost) in review; then part B (Settings).

Two PRs:

- **A — Cost:** today, the last two weeks, budgets, per milestone / agent / model, estimate vs actual.
- **B — Settings:** budgets, limits, Copilot / Autopilot and its limits, network, notifications, sandbox
  mode, language, theme, sounds, reduced motion.

## Design (A, ADR 0055)

- `costs` projection adds `model:<model>` rows (version 2). The screen reads `state.costs`, `tasks`,
  `milestones`, `settings` and `teamProposals`; pure reads in `screens/cost/model.ts`.
- Today (UTC) and this project: API spend, with subscription use at API prices when there is any.
- Budget bars (`Meter`, `warnAt 0.8`) for the daily and project budget when set; otherwise a pointer
  to Settings.
- The last 14 UTC days as stacked bars (Recharts 3.11.3, token colours, no animation, text label).
- Per milestone (tasks added up, plan order), per agent (by name), per model, each with a share bar
  and unpriced tokens noted.
- Estimate vs actual: the approved team's low / medium / high per milestone beside tokens used.

## Tests (A)

- Unit: `screens/cost/model.test.ts` (UTC day, 14 days, breakdown order, milestone sums, 80 % / 100 %,
  newest approved estimate); core `cost.test.ts` asserts model rows.
- e2e: `tests/e2e/cost.e2e.ts` — the demo's $2.75 + $1.45 show as today and total, per agent and per
  model; screenshots dark / light × English / Hindi; no CSP violation.

## Part B

Planned after A merges: read §1.18 and the settings routes, and record any product gap in
docs/open-questions.md before building it.
