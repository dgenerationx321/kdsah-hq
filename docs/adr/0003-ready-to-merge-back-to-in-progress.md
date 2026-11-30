# ADR 0003: A denied merge sends the task back to in progress

Date: 2026-11-30 · Status: Accepted · Plan: docs/plans/p0-04-projections.md (D1)

## Context

§2.1's task state machine has no way out of `ready_to_merge` except `done` (user merges), `blocked` or
`cancelled`. The merge is one of the four user approval points (§1.9), and the Inbox lets the user deny
an action (§2.3 `POST /api/projects/:id/actions/:actionId`: approve, edit, deny). Denying a merge
because something still needs changing had nowhere to send the task; P0-11 implements that action.

## Decision

Add the transition `ready_to_merge → in_progress` ("user denies merge"). The author's agent picks the
task up again, pushes changes, and the task goes back through checks and gates as for any new push.

## Consequences

- The tasks projection allows the edge; the exhaustive transition-table test lists it.
- A denied merge costs another checks + gates round; the round counter is unchanged by the denial
  itself (rounds count failed checks/gates only).

## Spec sections changed

- §2.1 State machines: `ReadyToMerge --> InProgress: user denies merge (ADR 0003)` added to the diagram.
