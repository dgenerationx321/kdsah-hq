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
