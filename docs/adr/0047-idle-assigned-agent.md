# ADR 0047: An assigned agent left idle is reached again

Date: 2026-12-04 · Status: Accepted · Found by the Phase 2 gate scenario (CI, P3-02 part B)

## Context

When the scheduler assigns a task (§2.5) it nudges the agent's live session or starts the agent. A nudge
can reach a session that is ending — the agent's CLI (or a fake agent's script) is already exiting after
its previous turn — so the agent ends `idle`, with no session, and nothing starts it again: the task stays
`assigned` for good. The Autopilot gate scenario hit this on CI. ADR 0039 fixed the same race for the lead
(a lead with unread messages and no session is started); worker agents had no such net.

## Decision

On every scheduler pass, a task still `assigned` 30 s after its last change whose agent is `idle` is
reached again: the nudge if the agent's session is alive, otherwise a start with the task's prompt — at
most every 2 minutes per agent (four times the wait), only in an active project and within the machine's
free agents. The wait is a wiring option (`assignedRetryMs`) so tests can shorten it.

## Consequences

- A task is never left assigned to an agent that is not working on it; the cost is at most one extra
  nudge or start per stranded agent every 2 minutes.
- Agents that are `offline` are still handled by recovery and the watchdog, unchanged.
