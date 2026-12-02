# ADR 0027: Scheduler — slots, readiness, agent choice and the lead's priority

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-05)

## Context

§2.5 gives the scheduler tick in pseudo-code: no work while paused, slots from machine, account and
project limits, ready tasks (needs done, no locked path), an order, and the first idle, authed agent of
the role (preferring warm context). It leaves open how the lead's priority (`set_priority`) is stored —
§1.5 has no event for it — which states use a slot or keep an agent busy, and how an assigned agent
learns about its task.

## Decision

1. **Priority**: `set_priority` records `tasks.prioritized { taskIds }` (§1.5 addition); the `priorities`
   projection ranks the listed tasks 0, 1, 2… and each new order replaces the old one. Unlisted tasks
   follow the listed ones.
2. **Tick** (`core/scheduler/tick.ts`, pure): nothing while the project is not active (paused, emergency
   stop or budget pause); slots = min(machine free, project `maxParallel` − its working tasks), and per
   account its free agents. A slot is used by a task in `assigned`, `in_progress`, `checks` or `gates`.
   Ready = `todo`, every need `done`, and no path of `files ∪ shared` overlapping a path held by a task in
   `assigned` … `ready_to_merge` or `blocked` (ADR 0023's holding states and the same overlap rule as
   plan validation, ADR 0026). Order: milestone position, priority rank, size (S < M < L), creation, id.
   Agent: role matches, status `idle` (online and signed in), no task in a holding state (one task at a
   time — waiting for a merge still counts), account not full; the agent that did one of the task's
   needs first, else the earliest hired. Within one tick each assignment holds its paths and its agent at
   once. Branch: `<agent>/<task-id>-<slug>` (§1.11, title slug of at most 40 characters).
3. **Daemon**: the supervisor runs the tick in each project's queue after every PR reconcile (every poll,
   default 2 s, real wiring 10 s — inside §2.5's "every 5 s"); it records `task.assigned` and a message
   from HQ to the agent; an agent whose session runs gets the wake nudge (§1.6), one without a session is
   started with its task as the prompt. The machine's agent limit is the wiring's `machineMax`, else the
   §1.17 suggestion from CPUs and RAM; the project limit is `project.json` `limits.maxParallel`, read on
   each pass (`ProjectRegistry.config`).

## Consequences

- Locks are not separate rows: a task's paths are held while it is in a holding state, the same rule the
  guard uses, so the scheduler and the guard can never disagree. The §1.5 `locks` table stays unused.
- Account limits per account plug into `limits.accountFree` once accounts carry agent limits.

## Spec sections changed

§1.5 (`tasks.prioritized`), §2.5 (the details above).
