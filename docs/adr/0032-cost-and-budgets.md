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
   a damaged file falls back to the shipped table with a warning. A model is matched by its exact id, or by
   that id followed only by date, context or version suffixes (`-20260401`, `[1m]`, `@…`) — never a
   looser prefix. No row: tokens are recorded, the cost is unknown (never guessed) — today every Codex
   model, and Claude Haiku 5.5, whose rate depends on the prompt size (one rate would undercount it).
   Fast-mode premiums are not modelled; such usage is priced at the standard rate.
2. **Reading usage.** On a `Stop` hook the supervisor reads the transcript after its offset with the
   agent's adapter (`parseUsage`, bounded per call; a single line too long to find its end within a few
   windows is skipped, never scanned to the end of the file). The payload comes from the agent, so the path
   must be the agent's own session transcript: an existing `.jsonl` file of at most 1 GiB inside the CLI's
   transcript folder for this user (`$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`;
   `$CODEX_HOME/sessions` or `~/.codex/sessions`), named after the agent's session (the Stop's session must be the one its SessionStart reported; Claude
   Code: `<session>.jsonl` in the folder Claude Code names after the agent's workspace — its path with
   every non-alphanumeric character as `-`; Codex: a rollout ending in `-<session>`), and not claimed by
   another agent of the project. Model ids longer than 200 characters are not recorded, and suffixes are
   peeled one at a time, so a crafted id costs linear time. Paths are
   resolved to their real spelling (on Windows also case-folded); each path keeps its own offset, so
   naming another file never re-counts anything. An sbx agent's transcript lives in its VM and is not read
   in v1. Usage is summed per model per stop: one `usage.recorded` per model, carrying the agent's current
   task, the cost estimate, the billing mode, the transcript path and the offset after it — so a restart
   resumes where it left off. Before a project's agents are stopped, whatever their claimed transcripts hold
   since the last Stop is recorded (each path checked again first; a stopped session's last Stop never
   arrives).
3. **Billing mode.** An agent on an `api_key` account is in API mode; every other agent (subscription,
   OAuth, none) is in subscription mode: its usage is shown with an API-equivalent value and never counts
   against a budget.
4. **Costs.** A `costs` projection keeps tokens, API spend and API-equivalent value per agent, task, day
   (UTC) and project, plus how many tokens had no price; per milestone is the sum of its tasks.
5. **Budgets** (pure `core/cost/budget.ts`). `project.json` `limits.dailyBudgetUsd` (today's API spend,
   UTC day) and `limits.projectBudgetUsd` (all API spend). At 80 % and at 100 %: `budget.warning` and one
   `budget` Inbox item, once per scope, level and limit (and day, for the daily budget). The pause is
   decided from the spend on every check, never from earlier warnings: whenever a limit is spent and the
   project is active, it is paused (reason `budget`) and its agents stopped the way an emergency stop does
   (tokens revoked, reason `project`). A spent budget also refuses the project's resume until the limit is
   raised; after that the agents come back through the watchdog. HQ never resumes a budget pause by itself.

## Consequences

- An agent could write fake usage lines into its own session transcript; that only changes its own
  numbers. A Lite agent runs as the user and could still forge anything it writes; the checks above stop
  re-counting and other agents' or the user's own transcripts. Real billing remains the provider's.
- Team estimates (§1.14 "Estimates") come with the team proposal (P2-08).

## Spec sections changed

§1.14 (the details above), §2.6 (`~/.kdsah-hq/prices.json`).
