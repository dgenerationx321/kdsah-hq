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
3. **Daemon**: the supervisor ticks every 5 s (§2.5; `scheduleMs`) in each project's queue, on its own
   timer — the tick is local, so a failing git host never stops assignment and a slow one delays it by
   at most the reconcile already queued (a timer never queues a second job of its kind for a project);
   a project still recovering waits for its recovery. Nothing is assigned while agents may not start (no passkey, ADR
   0011). It records `task.assigned` and a message from HQ to the agent; an agent whose session runs
   gets the wake nudge (§1.6), one without a session is started with its task as the prompt. If that start
   fails, the task goes back to `todo` (branch kept, as recovery does) and the agent is offline, so the
   next tick may choose another agent.
4. **Limits**: the machine limit (§1.4 "maximum concurrent agents across all projects") is the wiring's
   `machineMax`, else the §1.17 suggestion from CPUs and RAM. It counts, across all projects, every
   agent running a session for work (`provisioning`, `signing_in`, `working`, `needs_input`,
   `stuck` — the lead and gate agents too) plus every agent holding a working task — paused projects too: a pause
   assigns nothing new (since ADR 0073 the user's pause also stops the agents). Idle agents are not counted. Projects are
   scheduled in the registry's order (project priority, then age), so a higher-priority project usually
   gets free machine slots first (best effort: a project whose queue is busy ticks later). The project limit is
   `project.json` `limits.maxParallel`, read on each tick (`ProjectRegistry.config`, parsed once per
   file content; a broken file warns once and reads as the defaults).

## Consequences

- Locks are not separate rows: a task's paths are held while it is in a holding state, the same rule the
  guard uses, so the scheduler and the guard can never disagree. The §1.5 `locks` table stays unused.
- Not wired yet, each carried by a later task: per-account limits (`limits.accountFree`) with the
  hiring pipeline and accounts (P2-09); emergency stop (P2-13) and budget pause (P2-15) set the tick's
  `paused` input; the user's own machine limit comes with the Settings screen (Phase 3) — until then the
  CPU/RAM suggestion applies.

## Spec sections changed

§1.5 (`tasks.prioritized`), §2.5 (the details above).
