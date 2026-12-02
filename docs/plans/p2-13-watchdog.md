# P2-13 Watchdog, sleep, emergency stop

Spec: full-project.md §1.12, §2.5 (watchdog, recovery), §2.3 (emergency stop); ADR 0031.
Goal: stuck or silent agents are nudged, restarted, then escalated; offline agents with work are
restarted or their task returned; a wake from sleep runs recovery; one call stops every agent.
Branch: `feat/p2-watchdog`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Design (ADR 0031)

- `core/projections/watchdog.ts` (last activity, strike); `core/recovery/watchdog.ts` (`scanWatchdog`,
  `sleptBetween`), pure.
- Supervisor: a 60 s watchdog pass per project (nudge, restart, escalate, return task); a 15 s clock
  check that runs recovery after sleep; `emergencyStop(project | all)`.
- Routes `POST /api/projects/:id/emergency-stop`, `POST /api/emergency-stop`; registry pause reason;
  CLI `kdsah-hq emergency-stop [project]`.

## Tests

- Watchdog: strikes 1–3 for working agents; activity resets; sleep not counted; stuck left alone;
  offline with work: restart, restart, escalate + return; windows from role files.
- Sleep: gap detection.
- Daemon: a silent working agent is nudged, then restarted, then escalated (short windows); emergency
  stop pauses and stops every agent, records the event; CLI argument parsing.

## Review fixes (independent review of PR #47)

- The watchdog never restarts an agent the user stopped (emergency stop, agent stop, passkey reset —
  reason `user`); it acts only in active projects and while agents may start; failed starts are marked
  `session_lost`; no agent starts in a paused project (recovery there restarts nobody).
- A restarted session's lifecycle events move the clock but not the strike, so a hung agent reaches
  strike 3; stuck agents return to work through their own hooks.
- A watchdog pass checks the clock first (no false strike after sleep); an emergency stop revokes every
  token at once, also for a project this daemon does not run.
- Escalation re-reads the task and says whether it was requeued; no blocker message to a stuck lead;
  CLI `emergency-stop` with no daemon says so and exits 0.
- Second review: stops with the project use reason `project` (the watchdog brings those agents back
  after resume; only a single-agent user stop stays stopped); an agent back from stuck is watched
  again; no duplicate revoke on emergency stop.
- Tests: user-stopped agents ignored; lifecycle vs progress in the projection; emergency stop then no
  watchdog action.
