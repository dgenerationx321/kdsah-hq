# P2-14 Rate limits, revert

Spec: full-project.md §1.8 (Notification), §1.12, §2.3 (revert route); ADR 0033; OQ-23.
Goal: rate-limited agents pause with the reset time and resume by themselves, no task failed; a done
task can be reverted (revert PR opened, task back to `todo`).
Branch: `feat/p2-ratelimit`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Design (ADR 0033)

- `core/recovery/ratelimit.ts` (`rateLimitPauses`, `rateLimitResumes`), pure.
- Hooks: Notification/Stop → supervisor `detectRateLimit` (payload and, on Stop, recent output).
- Supervisor: pause events; the 60 s pass and recovery resume due agents (nudge or start).
- `POST /api/projects/:id/tasks/:taskId/revert` → supervisor `revertTask`.

## Tests

- Pause: the agent and same-account agents; default wait without a reset time; stopped agents left.
- Resume: due agents only.
- Daemon: a Notification with a limit pauses the agent; it resumes after the reset; revert opens a
  revert PR and returns the task to todo; refusals (not done, no PR).

## Review fixes (independent review of PR #49)

- One output feed per agent, replaced on every start and ended with the session and on shutdown.
- Terminal output is checked only for CLIs that report limits there (Codex, `limitsInOutput`), last
  lines without colour codes — Claude Code's code and test output can no longer pause anyone.
- Account mates pause only while idle or working; a rate-limited reviewer keeps its gate run;
  recovery resumes due agents.
- Tests: account mates in other states untouched; rate-limited reviewer keeps its run; the terminal
  path with a single feed across restarts.
- Second review: output buffers cleared on pause and resume (no stale re-pause); full escape grammar
  removed and cursor moves read as line breaks (terminal-text.ts, tested); feed ended on a failed start.
