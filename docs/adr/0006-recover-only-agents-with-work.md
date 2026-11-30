# ADR 0006: On startup, restart only agents that have work to resume

Date: 2026-12-01 · Status: Accepted · Plan: docs/plans/p0-11-task-flow-recovery.md

## Context

§2.5 "Recovery on daemon start" restarts every agent in `working`, `idle` or `needs_input` whose session
is not alive, with a resume prompt built from its task. An `idle` agent with no active task has no
task, handoff or branch to put in that prompt: starting a session for it spends tokens and a sandbox for
nothing, and the session would immediately find no work.

## Decision

Recovery restarts an agent whose session is not alive when it is in `working`, `idle`, `needs_input`
or `provisioning` (a restart that was cut short)
**and** has an active task (assigned, in progress, checks, gates, ready to merge or blocked). An idle
agent without a task keeps no session; it gets one when the scheduler next assigns it work (Phase 2).

## Consequences

- No idle sessions after a restart; fewer wasted tokens on subscription accounts.
- Every restarted session has a real resume prompt.

## Spec sections changed

- §2.5 Recovery: "for agent in agents where status in (working, idle, needs_input) **and the agent has
  an active task**".
