# P0-12 Gate scenario tests, docs, phase close

Spec: full-project.md §1.21 Phase 0 gate ("a fake agent takes a scripted task to a merged PR on a local
git remote, and a daemon restart mid-task resumes correctly"), §1.12 (daemon crash: resume from the last
checkpoint), §2.5 (recovery), §2.8 (scenario tests, local bare remote). Phase plan:
docs/plans/phase-0.md §1 (definition of "resumes correctly") and P0-12.
Goal: prove the Phase 0 gate with **real processes** on every CI OS: a real daemon process (hard-killed
mid-task), real detached fake-agent processes, real git on a local bare remote, and the real CLI.
Branch: `feat/p0-gate-scenario`
Status: Done (merged, PR #14; 4-OS CI green)
Stopped at / next step: merged. Phase 0 gate awaits the user's sign-off (they change "Current phase" in CLAUDE.md).

## Design

`tests/scenario/gate.test.ts`, one temp world per scenario:

1. A bare remote and a user clone; a free port; a config file for the test-only daemon entry
   (`packages/daemon/dist/testing/main-fake.js`: fake agents, child-process sessions, local provider).
2. Start the daemon process; register the clone **with the real CLI** (`npx kdsah-hq` path, which finds
   the running daemon); stop the daemon gracefully.
3. Seed `agent.hired`, `task.created`, `task.assigned` into `project.db` (no scheduler or lead in
   Phase 0, OQ-1) through the real event store and projections.
4. Start the daemon again: **recovery** sees an agent with work and no session and starts it — the
   same path a real restart takes.
5. Drive and break the run with the agent's pause points, a **hard kill** of the daemon process
   (`SIGKILL` / `TerminateProcess`), and approvals through the HTTP API.

| Scenario | Break                                                                                                    | What must happen                                                                                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1       | none                                                                                                     | merge item appears; approve; task `done`, PR merged, file on `main`                                                                                                                                                   |
| S2       | daemon hard-killed after the branch is pushed, before the PR; agent keeps running                        | agent keeps calling `open_pr` while HQ is down (hooks dropped, MCP retried; no PR yet — HQ opens it, ADR 0066); restarted daemon sees the agent alive, opens the PR on its retried call → merge item → approve → done |
| S3       | daemon **and** agent killed after the PR is opened, before the handoff                                   | restarted daemon restarts the agent with a new token; the agent resumes idempotently (no second PR) → merge item → approve → done                                                                                     |
| S4       | daemon hard-killed while the merge item is open; the PR is merged directly on the provider ("on GitHub") | restarted daemon records `pr.merged` once, finishes the task and resolves the item                                                                                                                                    |

**Invariants checked after every scenario** (phase-0.md §1), on the stopped daemon's `project.db`:

1. task `done`; PR merged on the provider; `src/hello.txt` on the bare repo's `main`;
2. exactly one `pr.opened`, one `pr.merged` and one `task.assigned`;
3. projections rebuilt from snapshot + tail equal a replay of every event from id 1;
4. every transition is legal — the replay applies the §2.1 rules and would throw on an illegal one.

Small wiring addition: `AgentRuntime.sessionEnv` (extra environment for agent sessions, here
`KDSAH_FAKE_PAUSE`) — needed because agent processes now get an allowlisted environment only.

## Files

`tests/scenario/gate.test.ts`, `tests/scenario/gate-world.ts`; `packages/daemon/src/agents/supervisor.ts`
(`sessionEnv`), `packages/daemon/src/testing/main-fake.ts` (`agentEnv`); README "Development";
`docs/plans/phase-0.md` (status and results).

## Acceptance (= Phase 0 gate)

S1–S4 green in CI on macOS, Ubuntu, Windows and bare Linux. Declaring the gate passed and moving
"Current phase" in CLAUDE.md is the user's call (CLAUDE.md autonomous-mode stop point).

## Results

S1–S4 pass locally on Windows (about 6–7 s each). Mutation check: with recovery disabled the gate
fails. The gate's daemon snapshots every 3 events (`snapshotEvery` in the main-fake config, threaded
through `StartDaemonOptions` → registry → runtime via core's `withSnapshotEvery`), and the check asserts
that every projection has a snapshot before comparing snapshot + tail with a replay from event 1, so the
invariant is never a replay compared with itself.

## Review fixes (independent review of PR #14)

1. Killing the agent no longer trusts a bare pid: the fake agent writes `.fake-agent/exited` with its
   pid when it finishes, the session host treats that pid as gone, and the gate kills and checks the
   agent only through the session host (boot time + exit marker, EPERM = alive).
2. `stopDaemon`/`hardKillDaemon` return at once for a child that has already exited; a failed or hung
   shutdown request falls back to a hard kill.
3. Snapshot invariant made real (above).
4. `sessionEnv` is validated (`agents/session-env.ts`): `HQ_*`, session-host variables, `NODE_OPTIONS`,
   preload variables and secret-like names are refused.
5. Port race: the first daemon start retries on a new port if the daemon exits during start (before
   any agent knows the port).
6. `gate-world.ts` split: seeding and the database checks moved to `gate-checks.ts`.
7. Bare-Linux CI (container `node:22-bookworm-slim`, PID 1 does not reap): an orphaned agent killed
   after the daemon's hard kill stayed a zombie, and signal 0 still succeeds for a zombie. The session
   host now treats a `/proc/<pid>/stat` state of Z or X as exited on Linux, which also covers real
   containers run without an init.
8. macOS/Windows CI (S3, S4): a daemon hard-killed during a PR poll leaves the local PR store's lock
   behind. The store counted a lock stale after 30 s but waiters gave up after 15 s, so the restarted
   daemon's recovery (S3) and the test's merge (S4) failed before they could take it over. Now the
   heartbeat is 2 s, a lock is stale after 10 s, and waiters wait the stale time plus 5 s, so a crashed
   holder's lock is always taken over (`store.test.ts`).
9. A startup recovery that fails is no longer skipped until the next daemon start: the project stays
   pending and every poll retries recovery until it succeeds (`task-flow.test.ts`, mutation-checked).
10. Second independent review (fix delta, nothing blocking), all findings fixed: recovery retries back
    off exponentially (poll interval doubling, max 1 min); the PR store refuses to write if its lock was
    taken over while it stalled; secret-name check matches `AUTH` only as a whole segment (so
    `GIT_AUTHOR_*` is allowed) and adds access keys, PATs, sessions and connection strings; the gate's
    snapshot check requires a snapshot written by the daemon (after the seed) and at most
    `SNAPSHOT_EVERY` events old; the live-lock store test uses wider timing margins.
