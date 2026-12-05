# Phase 3 gate — record

Gate (full-project.md §1.21 and Part 3, Phase 3): performance budgets met with 20 simulated agents; the
setup wizard works on macOS, Ubuntu and Windows (experimental) in Playwright runs; first-time users finish
setup on each OS without help in usability tests; screenshots in every UI PR.

**Status: passed 2026-12-05 (declared by the user).** The automated half passed (Ubuntu, Windows and
bare Linux on every PR; macOS run 47518835892 on master). The user accepted the hosted-macOS event → UI
result (p95 ~138 ms after #96; ~47–67 ms elsewhere) and moved the usability sessions to before v1, with
a real-Mac check of the latency and 60 fps budgets and the deferred real-agent runs.

## Phase 3 work (all merged, CI green on Ubuntu, Windows and bare Linux)

| Item (§1.21)                                                                                     | Where                                                  |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Design system: tokens, palette, type, light/dark, Hindi and English                              | P3-02 (`packages/ui/src/design`, gallery `/__gallery`) |
| Screens: Lobby, Home, PRD, Plan, Team, Inbox, PRs and gates, Timeline, Cost, Settings (+Network) | P3-04 … P3-10                                          |
| Office: layout, sprites, pathfinding, event → animation, HUD, drawers, hotkeys                   | P3-11 (ADRs 0058–0061)                                 |
| Setup wizard UI per OS                                                                           | P3-13 (ADRs 0064, 0065, 0067; `open_pr`, ADR 0066)     |
| Telegram: pairing, notifications with links, pause/resume, emergency stop                        | P3-12 (ADRs 0062, 0063)                                |

## Performance budgets with 20 simulated agents (§1.16)

The simulator (`packages/daemon/src/testing/simulator.ts`, test-only, ADR 0001) runs a lead and 19
workers through whole task lifecycles — the lead hands each task over (walking to the desk), the worker
works (tools, messages, tokens), pauses on a rate limit (to the lounge and back), opens the PR, which goes
through checks, gates, ready and merged, then idles and takes the next — with the task and agent events
HQ records, one step every 50 ms (about 30 events a second). It runs no gates or terminals. No AI, no
network.

| Budget                      | Limit                        | Measured (Windows dev machine, Chromium)                                                                                              | Test                                                       |
| --------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| First load of the UI        | < 1.5 s                      | Lobby with its projects ~170 ms; a project's Home with its figures ~140 ms                                                            | `tests/e2e/performance.e2e.ts`; bundle budget in the build |
| Event → UI update           | < 100 ms                     | p95 ~67 ms of 60 samples (timed at the next frame)                                                                                    | `tests/e2e/performance.e2e.ts`                             |
| Office with 20 agents       | 60 fps active, ≤ 30 fps idle | active median ~56 fps; idle capped at 30                                                                                              | `tests/e2e/performance.e2e.ts`, `tests/e2e/office.e2e.ts`  |
| Browser tab memory          | < 300 MB                     | JS heap ~27 MB, ~430 DOM nodes after a minute of in-app navigation                                                                    | `tests/e2e/performance.e2e.ts`                             |
| Daemon idle CPU             | near zero between events     | ~1.6 % of one core, wired at production intervals with a browser connected (~0.7 % without agents; both include the idle test runner) | `packages/daemon/src/lifecycle/idle-cpu.test.ts`           |
| Timeline with 10,000 events | smooth scroll                | only visible rows drawn; pages on scroll                                                                                              | `tests/e2e/timeline.e2e.ts`                                |

The memory figure is the JS heap and DOM; canvas and GPU memory are not in it. CI and hosted macOS
runners render with software GPUs, so there the office only has to keep going (median ≥ 24 fps while it
runs at its active rate). **The 60 fps budget is a by-hand check on a real GPU**:
`KDSAH_PERF_REAL_GPU=1 pnpm test:e2e -- performance` on a Mac (and a Windows or Linux machine) with a real
GPU, recorded below.

| Date | Machine, GPU | Office median fps (active) | By  |
| ---- | ------------ | -------------------------- | --- |
|      |              |                            |     |

## Setup wizard on each OS (Playwright)

`tests/e2e/setup.e2e.ts` runs the wizard on a fresh daemon with the runner's **real** OS detection and
prerequisite checks, and fakes only accounts (in-memory), the repository (local) and the passkey
(Chrome's virtual authenticator). It runs on Ubuntu and Windows in CI on every pull request, and on macOS
in the `macos` workflow (run by hand at this gate, ADR 0013; it now includes the Playwright suite). The
test run's full loop is `tests/scenario/setup-test-run.test.ts`.

## macOS run (ADR 0013)

`macos` workflow on master, run 47511916862 (2026-12-05, hosted `macos-latest`: 3 cores, 7 GB, no real
GPU): lint, typecheck, unit, scenario and build passed; 126 of 128 Playwright tests passed.

- First load: Lobby 242 ms, a project's Home 250 ms (budget 1.5 s). Daemon idle CPU 1.53 % (< 3 %).
- **Event → UI p95 149 ms (p50 73 ms) — over the 100 ms budget on this runner** (p95 ~47–67 ms on the
  Ubuntu and Windows runners and on the Windows dev machine). Not loosened; for the user to decide with a
  run on a real Mac (`pnpm test:e2e`).
- The Inbox team-card test failed for the runner's size (a suggested agent limit of 1): a test bug, fixed in
  #94 (the shared e2e daemon pins its agent limit).

## Usability tests — runbook (first-time users, one session per OS)

Who: someone who has not used KDSah-HQ, with a GitHub or GitLab account and a Claude (or ChatGPT/OpenAI)
account; macOS, Ubuntu and Windows (experimental). The facilitator watches and does not help.

1. Give them only: "Install KDSah-HQ with `npx kdsah-hq` and set it up for a new project."
2. Note, per step of the wizard (machine, tools, sandbox, repository, AI accounts, passkey, network for
   the stack, Telegram (optional), test run (optional), PRD): time taken, whether they hesitated, read the
   help, or asked. Asking counts as "needed help".
3. Success: they reach the PRD screen with the wizard finished — and, if they ran it, the test run merged —
   without help. Record the OS, versions (`npx kdsah-hq doctor`), the time, every hesitation and any bug.
4. Afterwards ask: what was unclear; which words they did not understand (English and Hindi).
5. Pass: on each OS, users finish without help. A failed step becomes an issue and is fixed before v1.

Records go below, one row per session.

| Date | OS  | Person (role, not name) | Finished without help? | Time | Notes |
| ---- | --- | ----------------------- | ---------------------- | ---- | ----- |
|      |     |                         |                        |      |       |

## Still open, carried

- The real-agent runs (Phase 1 runs 2–8, OQ-16; the Phase 2 real run, OQ-17) happen with the user, before
  v1.
- OQ-31 (taking back a network grant early from Settings) waits for the user's answer.
