# Phase 3 gate — record

Gate (full-project.md §1.21 and Part 3, Phase 3): performance budgets met with 20 simulated agents; the
setup wizard works on macOS, Ubuntu and Windows (experimental) in Playwright runs; first-time users finish
setup on each OS without help in usability tests; screenshots in every UI PR.

**Status: the automated half is ready for the user's review; the usability tests need people.** Declaring
the gate passed is the user's (CLAUDE.md).

## Phase 3 work (all merged, CI green on Ubuntu, Windows and bare Linux)

| Item (§1.21)                                                                                     | Where                                                  |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Design system: tokens, palette, type, light/dark, Hindi and English                              | P3-02 (`packages/ui/src/design`, gallery `/__gallery`) |
| Screens: Lobby, Home, PRD, Plan, Team, Inbox, PRs and gates, Timeline, Cost, Settings (+Network) | P3-04 … P3-10                                          |
| Office: layout, sprites, pathfinding, event → animation, HUD, drawers, hotkeys                   | P3-11 (ADRs 0058–0061)                                 |
| Setup wizard UI per OS                                                                           | P3-13 (ADRs 0064, 0065, 0067; `open_pr`, ADR 0066)     |
| Telegram: pairing, notifications with links, pause/resume, emergency stop                        | P3-12 (ADRs 0062, 0063)                                |

## Performance budgets with 20 simulated agents (§1.16)

The simulator (`packages/daemon/src/testing/simulator.ts`, test-only, ADR 0001) drives 20 agents through
whole task lifecycles — assigned, working (tools, messages, tokens), PR opened, checks, gates, ready,
merged, idle, the next task — with the events HQ records for real agents, one step every 50 ms (about 30
events a second). No AI, no network.

| Budget                      | Limit                        | Measured (Windows dev machine, Chromium) | Test                                                       |
| --------------------------- | ---------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| First load of the UI        | < 1.5 s                      | ~160 ms                                  | `tests/e2e/performance.e2e.ts`; bundle budget in the build |
| Event → UI update           | < 100 ms                     | p50 ~25 ms, p95 ~66 ms                   | `tests/e2e/performance.e2e.ts`                             |
| Office with 20 agents       | 60 fps active, ≤ 30 fps idle | median 58 fps active; idle capped at 30  | `tests/e2e/performance.e2e.ts`, `tests/e2e/office.e2e.ts`  |
| Browser tab memory          | < 300 MB                     | JS heap ~30 MB after a minute            | `tests/e2e/performance.e2e.ts`                             |
| Daemon idle CPU             | near zero between events     | ~0 % of one core over 5 s                | `packages/daemon/src/lifecycle/idle-cpu.test.ts`           |
| Timeline with 10,000 events | smooth scroll                | only visible rows drawn; pages on scroll | `tests/e2e/timeline.e2e.ts`                                |

CI runners render with a software GPU, so CI holds the office to a floor of 24 fps; the 60 fps target is
checked on a real GPU: the macOS workflow (`macos`, run by hand at the gate, ADR 0013) and the usability
sessions below.

## Setup wizard on each OS (Playwright)

`tests/e2e/setup.e2e.ts` runs the wizard on a fresh daemon with the runner's **real** OS detection and
prerequisite checks — Ubuntu and Windows in CI on every PR, macOS on the `macos` workflow — and fakes only
accounts (in-memory), the repository (local) and the passkey (Chrome's virtual authenticator). The test
run's full loop runs in `tests/scenario/setup-test-run.test.ts`.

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
