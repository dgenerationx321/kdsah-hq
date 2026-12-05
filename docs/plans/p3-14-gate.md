# P3-14 Phase 3 gate

Spec: full-project.md §1.16 (performance budgets), §1.21 and Part 3 (Phase 3 gate), §1.17 (wizard);
docs/plans/phase-3.md P3-14; ADR 0001 (test-only kinds), ADR 0013 (macOS by hand).
Branch: `feat/p3-gate`
Status: In progress
Stopped at / next step: in review; then the macOS run, the usability sessions and the user's decision.

## What

- A test-only simulator in the daemon's `testing` entry: a lead and 19 workers through whole task
  lifecycles (handover, work, a rate-limit pause, PR, checks, gates, ready, merged, idle) with the task and
  agent events HQ records, at a steady rate; deterministic `step()` for tests.
- Playwright budgets on a daemon of its own with the simulator: first load (Lobby with its projects; a
  project's Home with its figures), event → screen (p95 of 60, timed at the next frame), office at its
  active rate (CI floor on software GPUs; 60 fps with `KDSAH_PERF_REAL_GPU=1` on a real GPU), tab memory
  through a minute of in-app navigation (JS heap and DOM nodes).
- Daemon idle CPU with a wired project at production intervals and a browser connected.
- The `macos` workflow runs the Playwright suite too (the wizard and the budgets on macOS).
- `docs/gates/phase-3.md`: evidence, the wizard per OS, the usability runbook.

## Tests

`simulator.test.ts`, `tests/e2e/performance.e2e.ts`, `lifecycle/idle-cpu.test.ts`.
