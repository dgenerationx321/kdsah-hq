# ADR 0032: Cost — usage from transcripts, the price table, budgets

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-15)

## Context

§1.14: on each `Stop` hook HQ reads new lines of the CLI's transcript (`transcript_path`) for per-response
usage and records `usage.recorded`; `prices.json` holds per-model rates, versioned and updatable without
a release, never hardcoded; API mode: tokens × price per agent, task, milestone and day, with daily and
per-project caps (80 % a warning, 100 % agents pause); subscription mode: tokens and an API-equivalent
value. Open: where the shipped table lives and how it is updated, how the read offset survives a restart,
which path HQ may read (the hook payload comes from the agent), which agents count against a budget,
and what "agents pause" does.

## Decision

1. **Price table.** HQ ships `packages/skills/prices.json` (first-party Claude rates from Anthropic's
   published model table; cache reads and writes as published, else 0.1× and 1.25× the input rate).
   `~/.kdsah-hq/prices.json`, when present and valid, replaces it — the update path without a release;
   a damaged file falls back to the shipped table with a warning. A model is matched by its id, else by the
   longest id that prefixes it (date or context suffixes). No row: tokens are recorded, the cost is
   unknown (never guessed) — today that is every Codex model.
2. **Reading usage.** On a `Stop` hook the supervisor reads the transcript after the agent's offset with
   its adapter's `parseUsage` (bounded per call). The path must be an existing `.jsonl` file inside the
   CLI's own transcript folder for this user (`$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`;
   `$CODEX_HOME/sessions` or `~/.codex/sessions`); anything else is ignored with a warning. An sbx agent's
   transcript lives in its VM and is not read in v1. Usage is summed per model per stop: one
   `usage.recorded` per model, carrying the agent's current task, the cost estimate, the billing mode, the
   transcript path and the offset after it — so a restart resumes where it left off.
3. **Billing mode.** An agent on an `api_key` account is in API mode; every other agent (subscription,
   OAuth, none) is in subscription mode: its usage is shown with an API-equivalent value and never counts
   against a budget.
4. **Costs.** A `costs` projection keeps tokens, API spend and API-equivalent value per agent, task,
   milestone, day (UTC) and project, plus how many tokens had no price.
5. **Budgets** (pure `core/cost/budget.ts`). `project.json` `limits.dailyBudgetUsd` (today's API spend in
   the project) and `limits.projectBudgetUsd` (all API spend). At 80 %: `budget.warning` (80) and one
   `budget` Inbox item, once per scope and day. At 100 %: `budget.warning` (100), a `budget` item, the
   project paused (reason `budget`) and its agents stopped the way an emergency stop does (tokens revoked,
   reason `project`), so they come back through the watchdog once the user raises the limit and resumes.
   HQ never resumes a budget pause by itself.

## Consequences

- An agent could write fake usage lines into its own transcript; that only changes its own numbers and
  cannot read anything HQ does not already parse. Real billing remains the provider's.
- Team estimates (§1.14 "Estimates") come with the team proposal (P2-08).

## Spec sections changed

§1.14 (the details above), §2.6 (`~/.kdsah-hq/prices.json`).
