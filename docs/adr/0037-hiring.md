# ADR 0037: Hiring from the approved team

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-09)

## Context

§1.9: after approval 2 "HQ hires agents (sandbox, clone, role, skills)"; agents with `joinAt` join when
their milestone starts; the lead can re-propose to add a gate or retire an idle dev. P2-09: `team.approved`
→ `agent.hired` per agent (ids, names, CLI, tier, sandbox mode, account), then provisioning and the
sign-in queue as in Phase 1. Open technical points: how the team and the agents are matched (first team
and re-proposals), where names and ids come from, which account an agent uses, and where the sandbox mode
comes from before the setup wizard (OQ-24).

## Decision

1. **Reconcile, not replay.** An `approvedTeam` projection keeps the last approved team. Each scheduler
   pass (§2.5, in the project's queue) first runs a pure `reconcileTeam`: per role, the approved count
   (0 while its `joinAt` milestone has not started — approved, and every earlier position approved and
   completed) minus
   the active agents of that role is hired; a role over its count, or no longer in the team, retires idle
   agents with no task and no running gate review — agents whose start failed first, then idle ones,
   newest first; busy agents stay until a later pass finds them idle. The lead is
   never hired or retired here; existing agents are never swapped (a CLI change applies to new hires).
2. **Names and ids:** the user's names from the edit first (any script), then the first unused name from
   a built-in list of short distinct names (numbered past its end). The id is the name's slug (accents
   stripped) when that is a valid, unused, non-reserved agent id, else `agent-<n>`. Names and ids are
   never reused, stopped agents included.
3. **CLI and account:** `claude` → Claude Code, `codex` → Codex. Each hire gets the connected AI account
   of its CLI (Anthropic → Claude Code, OpenAI → Codex; an API-key account only with its key stored)
   with the fewest active agents in the project; with none, no
   account (the agent signs in through the Phase 1 sign-in queue).
4. **Sandbox mode (OQ-24):** this machine's `~/.kdsah-hq/settings.json` (`version`, `sandboxMode`),
   written atomically by `npx kdsah-hq sandbox sbx|lite` (owner-only file) and later by the wizard.
   Until it is set — or while it cannot be read — HQ hires no one and messages the user once per daemon
   run (with the parse error); retirements still happen. No default. A failing hiring pass is logged and
   never stops assignment.
5. **Recording and start:** `agent.hired` (status provisioning, a placeholder token hash — every start
   mints the real token), then `startAgent` (workspace, role file, skills, sandbox, session) with a short
   first prompt. Only as many hires are recorded per pass as the machine has free agents (§1.4); the
   rest are hired later. A failed start leaves the agent offline (`session_lost`); the next passes start
   it again with back-off (1, 2, 4 … 30 minutes), or retire it first if the team shrank.
   Retiring records `agent.state stopped` with the new reason `retired`, ends the session and the Lite
   proxy, and drops the token.
6. **Not hired:** roles outside the role catalog (custom roles) are logged and wait for project role
   files.

## Consequences

- One mechanism covers the first team, `joinAt` arrivals and every re-proposal, and survives restarts
  (the projections are rebuilt from the log).
- Nothing runs anywhere until the user has chosen where agents run.

## Spec sections changed

§1.5 (`approvedTeam`, `agent.state` reason `retired`), §1.9 (hiring), §1.17 (`kdsah-hq sandbox`).
