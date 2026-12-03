# ADR 0044: Stopping one agent

Date: 2026-12-03 · Status: Accepted · OQ-30 (answered: the suggested default) · Phase plan:
docs/plans/phase-3.md (P3-01)

## Context

§2.3 lists `POST /api/projects/:id/agents/:agentId/stop` ("Stop one agent") and §2.1 defines `stopped`
as "Removed from the team", but nothing said what happens to the agent's work, and hiring (ADR 0037)
reconciles the agents with the approved team on every pass — it would hire a replacement at once.

## Decision

1. The route (browser token, no passkey: it only narrows what HQ does) runs in the project's queue:
   - `agent.state stopped reason: "user"` with a fresh token hash, so the agent's token is refused at once;
   - its `assigned` / `in_progress` tasks go back to `todo` with their branches kept (§2.1, as for a lost
     agent); tasks past that (checks, gates, ready to merge) keep their PR;
   - the lead gets a message saying who left, which tasks returned, and that a role still needed comes
     back through `propose_team`;
   - its sandbox and session end (the retire path); then HQ reaches the lead (ADR 0039).
2. **Hiring:** an agent the user stopped after the last approved team keeps its slot empty
   (`reconcileTeam` counts it); the next approved team change fills it again. Agents retired by a team
   change are not counted.
3. **Gates:** a gate role whose agent the user stopped since the last approved team stays required
   (`requiredGates` counts it): its PRs wait for that gate (the lead is told it is unavailable) instead of
   skipping it — stopping the only QA agent never lets PRs merge unreviewed.
4. **Work coming back later:** a task that returns to its stopped author (a gate sending a PR back, a
   merge denied) goes back to `todo` on the next scheduler pass (`orphanedTasks`, pure), instead of waiting
   for a daemon restart's recovery.
5. The lead cannot be stopped this way ("pause the project instead"): it runs the project, and HQ would
   hire it again.
6. Agent ids are checked with `AgentIdSchema` before any lookup (which now refuses built-in object names
   like `constructor`), and lookups use own keys only. A stopped agent whose session outlived its stop (a
   failed kill, a crash in between) is ended at the next daemon start; its token was already revoked.
7. Stopping a stopped agent returns its row and records nothing; an unknown agent is a 404; a project whose
   agents this daemon does not run is a 409.

## Consequences

- The UI's Stop button (P3-07) has one meaning, and the office shows the agent leaving through the door.
- To pause work without changing the team, the user pauses the project.
- In Autopilot, the lead's new team proposal is approved without asking when it is inside the limits the
  user set (§1.9, ADR 0035), which can fill the slot again; in Copilot it waits for the user.
