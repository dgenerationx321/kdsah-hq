# P2-15 Cost

Spec: full-project.md §1.14; ADR 0032.
Goal: every agent's token usage is read from its transcript on each Stop, priced from `prices.json`, and
shown per agent, task, milestone and day; API-mode spend is held to the project's daily and total
budgets (80 % warning, 100 % pause).
Branch: `feat/p2-cost`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Design (ADR 0032)

- `packages/skills/prices.json` + `loadShippedPrices`; daemon: home override, fallback.
- `shared`: `usage.recorded` gains `mode`, `transcriptPath`, `nextOffset`; `CostRow`/`CostsState`.
- `core/cost/price.ts` (`priceUsage`, model match), `core/cost/budget.ts` (`budgetDecisions`),
  `core/projections/costs.ts`.
- Daemon: Stop hook → supervisor `recordUsage` (path check, offset, adapter `parseUsage`, events) →
  budget check (warnings, Inbox items, pause + stop at 100 %).

## Tests

- Pricing: exact and prefix match, cache rates, unknown model.
- Budgets: 80 % once per day and scope, 100 % pause, subscription spend never counts.
- Costs projection: per agent, task, milestone, day, project.
- Daemon: a Stop with a transcript records usage once (offset kept across calls), refuses paths outside
  the CLI's folder, and a budget overrun pauses the project and stops the agent.

## Review fixes (independent review of PR #48)

- The pause is decided from the spend on every check (refs carry the limit); a spent budget refuses
  resume until raised — a raise, a resume or an earlier pause can never switch the budget off.
- Only the agent's own session transcript is read (named after the session, not claimed by another
  agent); offsets per path; native, case-folded paths on Windows; a size cap and a bounded scan of
  oversized lines; usage flushed before agents are stopped.
- Model ids may carry repeated suffixes; Claude Haiku 5.5 left unpriced (tiered rate); UTC day named
  in the Inbox text.
- Second review: model ids capped and suffixes peeled linearly (no regex backtracking on crafted ids);
  the Stop session must match SessionStart, Claude transcripts must sit in the folder named after the
  agent's workspace, Codex rollouts must end in the session id; flushed paths re-checked.
- Tests: switching sessions never re-counts; other agents' and unnamed files refused; refuse resume
  over budget; raise, resume and a second pause.
