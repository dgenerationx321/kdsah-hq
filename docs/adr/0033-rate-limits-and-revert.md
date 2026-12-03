# ADR 0033: Rate-limit pause and resume; reverting a merged task

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-14)

## Context

§1.12: on a rate limit or provider outage the agent moves to `paused`, the UI shows the reset time, it
resumes by itself on reset, and no task is failed for it; a merged change that turns out bad is reverted
with one click, which opens a revert PR/MR and puts the task back to `todo`. §1.8 lists `Notification` as
the hook that detects rate limits, and each adapter has `isRateLimited` (it reads a reset time from the
CLI's message when there is one). Open: where signals come from besides the hook, who else is paused
(a limit belongs to the account), what happens without a reset time, how an agent gets going again, and
what the revert records.

## Decision

1. **Signals.** A `Notification` or `Stop` hook payload goes through the agent's adapter `isRateLimited`.
   For a CLI that reports limits only in its terminal (Codex; `AgentAdapter.limitsInOutput`), HQ also
   checks the last lines of each turn's output (escape sequences removed, cursor moves read as line breaks; the buffer is cleared whenever an
   agent pauses or resumes) on `Stop` — never for Claude Code,
   whose terminal shows code and test output that may mention limits. One output feed per agent,
   replaced on its next start and ended when its project stops, a start fails or HQ shuts down.
2. **Pause** (pure `core/recovery/ratelimit.ts`). The agent — and every other agent of the project on the
   same account that is idle or working, since a limit is the account's (one waiting for the user, stuck,
   signing in or offline keeps its state) — records `ratelimit.paused` (account and reset time) and
   `agent.state paused` (reason `rate_limit`, `resetAt`). Without a reset time HQ waits 15 minutes and
   then tries again. Its task is untouched; the scheduler gives a paused agent nothing; the watchdog
   leaves it alone; a gate run it holds stays with it (no second dispatch, no notice to the lead).
3. **Resume.** Every 60 s and at the end of every recovery pass, each agent paused for a rate limit whose reset time has
   passed records `ratelimit.resumed` and goes back to `idle`; a live session gets the wake nudge, an
   agent with an active task and no session is started with the resume prompt. A limit hit again pauses
   it again.
4. **Revert.** `POST /api/projects/:id/tasks/:taskId/revert` (a done task with a merged PR): HQ asks the
   provider to revert the PR (with the user's rate reserve), records `task.reverted` (PR and revert PR),
   and moves the task to `todo`, so the scheduler picks it up again. No passkey: a revert opens a PR and
   merges nothing. How the revert PR reaches the default branch before the task is rebuilt is OQ-23 (answered: ADR 0042 — the revert PR is a merge item and the task waits for it).

## Consequences

- An account limit pauses every agent of the project on that account at once, instead of each one
  hitting it in turn.

## Spec sections changed

§1.12 (the details above), §2.3 (revert route behaviour).
