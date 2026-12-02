# ADR 0031: Watchdog, sleep detection and emergency stop

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-13)

## Context

§2.5: every 60 s, an agent `working` with no `tool.used` or status event for its role's idle window is
nudged; after a second window its session is stopped and restarted with the resume prompt; the third time
the lead is told and an action is created for the user. §1.12: a wake from sleep is detected by a clock
gap and triggers the recovery pass; an emergency stop stops every agent of a project (or all projects) at
once. The P2-13 task adds that the watchdog also decides about offline agents (Phase 1 left them). Open:
what counts as activity, how strikes are remembered, what happens to an offline agent's task, how the
watchdog avoids counting sleep as idleness, and what an emergency stop records.

## Decision

1. **Activity.** Any event an agent records itself (its hooks and Team MCP calls: actor = the agent) is
   activity. A `watchdog` projection keeps, per agent, the last activity and the current strike
   (`watchdog.stuck` 1, 2, 3). Only progress resets the strike: the agent's own lifecycle events
   (`agent.state` from SessionStart, UserPromptSubmit, Stop) move the clock but not the strike, so a
   restarted session that does nothing still reaches strike 3. Events HQ records about the agent (a
   restart, a nudge) are not activity at all.
2. **Windows.** The role file's `watchdog.idle_minutes` (default 20 for a role without a file). Time spent
   asleep does not count: after a wake, idleness is measured from the wake.
3. **Working agents** (pure `core/recovery/watchdog.ts`): idle for a window → strike 1, nudge (the fixed
   wake text into a live session); a window after strike 1 → strike 2, restart (session stopped, started
   again with the resume prompt and the last handoff); a window after strike 2 → strike 3, escalate:
   the agent becomes `stuck` (reason `watchdog`), the lead gets a `blocker` message, and the user an
   `escalation` item (once per agent and task). A stuck agent is left alone until it shows activity again.
4. **Offline agents with active work** (an assigned task in `assigned` … `gates`) whose session was lost
   or that were stopped with their project (reason `session_lost`, none, or `project` — an emergency stop,
   a pause or a passkey reset; only an agent the user stopped by itself, reason `user`, stays stopped):
   strikes 1 and 2 restart it, a window apart; strike 3 escalates as above and, for a task in `assigned`
   or `in_progress`, gives it back to `todo` (branch kept), so the scheduler can pick another agent. The
   watchdog acts only in active projects and only while agents may start (a passkey exists), so agents
   stopped with their project come back once it is resumed. A stuck
   agent's own hooks bring it back to work once it shows life.
5. **Sleep.** The daemon checks the wall clock every 15 s; a gap of more than a minute beyond that means
   the machine slept: every project runs its recovery pass (sessions checked, dead ones restarted with the
   resume prompt, PRs reconciled) and the watchdog's clock restarts from the wake.
6. **Emergency stop.** `POST /api/projects/:id/emergency-stop` and `POST /api/emergency-stop` (all
   projects), and `kdsah-hq emergency-stop [project]`: HQ records `emergency.stop` and pauses the project
   (`project.paused`, reason `emergency`, so nothing is scheduled), then revokes every agent's token at once
   and ends sandboxes and sessions. No agent starts in a paused project (recovery reconciles but restarts
   nobody there) until it is resumed. No passkey is needed — stopping is always safe;
   resuming is the ordinary resume, and work picks up through recovery and the watchdog.

## Consequences

- The watchdog's actions are events (`watchdog.stuck`, `agent.state`, messages, actions), so the timeline
  shows every nudge, restart and escalation.
- What the user can do with a watchdog escalation follows OQ-22's answer.

## Spec sections changed

§1.17 (CLI `emergency-stop`), §2.3 (`POST /api/emergency-stop`), §2.5 (the details above).
