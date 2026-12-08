# Pause stops agents; the lead's unread messages always reach it (ADR 0073)

Status: Done (PR #105, merged 2026-12-08) · Branch: `fix/pause-stops-agents`

**Found in the user's first local run (Lite).**

1. The project was paused (with `Space`) while the lead's session was alive.
2. The user then approved the spec, so the decision went to the lead.
3. Because the project was paused, HQ skipped reaching the lead. After the resume nothing nudged the
   live, idle lead, and the project waited forever.
4. While the project was paused, new input still woke the lead.

**The HLD says a pause stops agents** (§1.4, §2.3, the `Space` hotkey, the CLI). The code only stopped
assigning work.

**Changes:**

- `agents/supervisor.ts`:
  - `pause(projectId)`: pauses, revokes and stops every agent, like a budget pause.
  - `wake` is skipped while the project is paused.
  - `leadMailNow` nudges a live idle lead whose messages stayed unread for `leadMailRetryMs`
    (default 30 s), at most every 2 minutes.
- `projects/control.ts`: `pauseProject(registry, supervisor, id)` is now async and stops the agents.
  Used by:
  - the pause route (`http/routes/projects.ts`, which now gets the supervisor from `http/server.ts`);
  - Telegram's pause button (`notify/telegram.ts`).
- Resume: `resumeProject` calls `supervisor.resumed` (the recovery pass at once). `core/recovery/plan.ts` restarts agents offline with reason `project` (review finding: otherwise they waited for a 15–30 minute watchdog window and came back with a strike).
- ADR 0073; ADR 0027 point 4 notes the amendment.

**Tests** (`agents/task-flow.test.ts`):

- pause stops every agent (offline, reason `project`), nobody restarts while paused, a second pause
  records nothing new, and resume restarts the agent with work;
- a live idle lead with an unread message is nudged once;
- a paused project's lead is not woken, and the nudge comes after the resume;
- the pause test uses the real watchdog windows, so only the resume can bring the agent back in time, and no `watchdog.stuck` is recorded;
- core: `planRecovery` restarts an agent offline with reason `project`, and no other offline reason.

**Checks:** lint, typecheck, unit, scenario.
