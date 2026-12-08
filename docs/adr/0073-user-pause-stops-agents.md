# ADR 0073: The user's pause stops the project's agents; an unread lead message is never left waiting

Date: 2026-12-08 · Status: Accepted · Amends ADR 0027 point 4 (a pause did not stop running agents)
and ADR 0039 (reaching the lead)

## Context

The HLD says a pause stops agents:

- §1.4: "A paused project stops its sandboxes and frees RAM";
- §2.3: pause and resume "Stop or start a project's agents";
- the `Space` hotkey: "Pause / resume all agents";
- the CLI: "stop a project's agents, free RAM".

The code did something else. The user's pause (UI, CLI, Telegram) only set the project's status, so the
scheduler assigned nothing new. ADR 0027 point 4 described this as "a pause assigns nothing new but does
not stop running agents". The budget pause and the emergency stop already stopped every agent.

In the user's first local run this caused a stuck project:

1. The user paused the project (with `Space`).
2. The lead's session stayed alive.
3. The user approved the spec.
4. HQ skipped reaching the lead because the project was paused, so the decision message stayed unread.
5. After the resume nothing nudged the lead, because:
   - the "lead with unread messages" pass (ADR 0039) only starts a lead whose session is gone;
   - this lead's session was alive and idle.

The project waited forever. In the same paused state, new input still woke the lead through
`supervisor.wake`, which did not check the pause.

## Decision

1. **Pause stops agents** (`supervisor.pause`, used by `pauseProject` for the UI route, the CLI and
   Telegram). It works like a budget pause:
   - the project is paused first, synchronously, so nothing is scheduled;
   - every agent's token is revoked (offline, reason `project`);
   - every session and sandbox is ended (`stopProjectNow`).

   Pausing an already paused project still stops whatever runs, but records no second `project.paused`.
   A project whose agents this daemon does not run is only recorded as paused. If an agent cannot be
   stopped, the request fails with a 500 and the project stays paused.

2. **Resume brings agents back at once.** `resumeProject` calls `supervisor.resumed`, which runs the
   recovery pass in the project's queue (as at daemon start). `planRecovery` now also restarts an agent
   with work that is offline with reason `project` (stopped by a pause or an emergency stop) or
   `session_lost` (its Lite session ended when HQ stopped, so after a daemon restart it waited for the
   watchdog; found in the same run), with its
   resume prompt and no watchdog strike. Any other offline reason is still left to the watchdog. A lead
   with unread messages is started by the lead pass.
3. **A live idle lead with unread messages gets the one fixed nudge.** This applies when its messages
   are older than `leadMailRetryMs` (default 30 s, so the nudge sent with the message itself is read
   first). The rate limit is the same 2 minutes as starting a lead (ADR 0039). It covers a nudge that was
   skipped or lost, while paused or otherwise.
4. **`supervisor.wake` does nothing in a paused project.** The message waits, and point 3 delivers it
   after the resume.

Known limits:

- A lead that never drains its mail gets the nudge every 2 minutes. This covers both a nudge sent with
  the message that was not read and a lead stuck at a prompt.
- A rate-limited agent (`paused`) that the user pauses loses its reset time. It is restarted on resume
  and, if the provider still refuses, paused again by the rate-limit check.

## Consequences

- A paused project frees its RAM and machine slots, as the HLD says.
- Work in progress is resumed from the handoff and branch, as after a budget pause or an emergency stop.
- The lead can no longer sit idle with a decision it was never told about.
- No spec change is needed: this brings the code in line with §1.4 and §2.3.
