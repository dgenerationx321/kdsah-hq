# P2-05 Scheduler

Spec: full-project.md §1.9 (scheduler rules), §2.5 (tick); ADR 0023, ADR 0026, ADR 0027.
Goal: ready tasks are assigned to free agents automatically — a pure tick in `core`, run by the daemon
in each project's queue, and the assigned agent is told or started.
Branch: `feat/p2-scheduler`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P2-06.

## Design (ADR 0027)

- `shared`: `tasks.prioritized` event; `PrioritiesState`.
- `core/projections/priorities.ts`; `core/scheduler/tick.ts` (`tick`, `branchFor`, `branchSlug`).
- `daemon/agents/scheduling.ts` (`scheduleProject`, `defaultMachineMax`); supervisor `assignNow` after
  each reconcile; `ProjectRegistry.config(id)` reads `project.json`; `AgentWiring.machineMax`.

## Tests

- Tick: assigns with the branch; nothing while paused; waits for needs; never two holders of a path
  (also within one tick); order (milestone, priority, size, age); one task per agent, role, idle only,
  waiting-for-merge counts; warm context; machine, project and account limits.
- Branch slugs.
- Daemon: a todo task and an idle agent → assigned with the branch, the agent told, its session started.
- `daemon.json` rename retries on Windows' transient `EPERM`/`EBUSY`/`EACCES` (a scenario run hit an
  antivirus/indexer lock once; a daemon must not fail to start for that).

## Review fixes

- A failed start gives the task back to `todo`; no assignment without a passkey.
- The scheduler ticks on its own 5 s timer, not after the PR reconcile (offline git host).
- The machine limit counts running agents across projects (paused ones too: pause stops no agent).
- Timer jobs are not queued twice per project (a slow git host cannot grow the queue).
- `project.json` parsed once per content (a broken file warns once); `tasks.prioritized` ids unique.
- Tests: priorities projection; blocked holder, busy warm agent, unknown need/milestone, unknown
  account; paused project, failed start, `config()`; ADR 0027 and §2.5 updated (follow-ups named).
