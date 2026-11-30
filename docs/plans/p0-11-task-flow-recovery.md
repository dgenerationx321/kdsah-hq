# P0-11 PR reconcile, merge action, startup recovery

Spec: full-project.md §1.11 (PR linked to task by `[M1-T07]` title; the user merges), §1.12 (daemon
crash: state rebuilt from events, task resumes from its last checkpoint), §2.1 (task states, ADR 0003),
§2.3 (`POST /api/projects/:id/actions/:actionId`), §2.5 (gate pipeline, recovery on start: the provider
is the truth for PRs). Phase plan: docs/plans/phase-0.md → P0-11 (OQ-2 pass-through gates).
Goal: everything the gate needs between "agent opened a PR" and "PR merged", and a daemon start that
puts every task and agent back where the event log and the git provider say they are.
Branch: `feat/p0-task-flow-recovery`
Status: In review (autonomous mode)
Stopped at / next step: implemented; PR open, review + CI, then merge. Next: P0-12 gate scenario tests.

## Design

All decisions are pure functions in `core` that return events or actions; `daemon` executes them and
records results as events (§2.5).

**Actions projection** (`core/projections/actions.ts`, table `action_items`): `action.created` opens an
Inbox item, `action.resolved` closes it once (a second resolution is illegal). Added to
`PHASE0_PROJECTIONS`, the SQLite sink and the snapshot.

**PR reconcile** (`core/flow/reconcile-prs.ts`) — `reconcilePrs(state, providerPrs)` → events, idempotent
(the same provider list twice gives no new events):

- A PR is linked to a task by its title `[M1-T01] …` (§1.11).
- Unknown PR → `pr.opened`; its task `in_progress → checks`.
- Known open PR with a new head (a new push) → `pr.opened` again; a task in `checks`/`gates`/
  `ready_to_merge` goes back to `in_progress` then `checks` (the new code is checked again).
- PR merged on the provider and not yet recorded → `pr.merged` (with `mergeSha`); a task in
  `ready_to_merge` → `done`. A PR merged outside HQ while its task is earlier in the flow records
  `pr.merged` only (the task needs a person; Phase 2 raises an Inbox item).
- `PR.mergeSha` is added to the port type so reconcile can record it.

**Gate flow** (`core/flow/gate-flow.ts`) — for a task in `checks` with a PR: the checks result
(`GateRunner.runChecks`) gives `gate.started` + `gate.passed`/`gate.failed` for gate `checks`. Pass →
`checks → gates`; with no gates required (Phase 0, OQ-2) → `gates → ready_to_merge` and
`action.created { kind: merge }`. Fail → back to `in_progress` (rounds counted by P0-04). Phase 0's
`GateRunner` is pass-through (no check commands configured); Phase 2 runs the real commands and gates.

**Merge action** — `POST /api/projects/:id/actions/:actionId { decision }` (§2.3):

- `approve` on a `merge` item → `provider.merge(pr)` → reconcile (records `pr.merged`, task `done`) →
  `action.resolved approved`. A merge conflict or a moved head → 409 with the provider's message and fix;
  the item stays open.
- `deny` → task `ready_to_merge → in_progress` (ADR 0003) and `action.resolved denied`.
- Unknown or already resolved item → 404 / 409.

**Recovery** (`core/recovery/plan.ts`) — `planRecovery(state, alive)` → actions, following §2.5:

- For agents in `working`, `idle` or `needs_input` whose session is not alive **and that have an active
  task** → `restart` with a resume prompt (task, title, branch, last handoff summary). **ADR 0006:** an
  idle agent with no task is not restarted (it has nothing to resume; it gets a session when it is
  next assigned work).
- A task whose agent is stopped or gone → `return-task` (`assigned/in_progress → todo`, branch kept).
- PR state comes from one reconcile pass with the provider before new work (the provider is the truth).

**Agent supervisor** (`daemon/agents/supervisor.ts`) — per project, with injected `AgentAdapter`,
`SessionHost` and `GitProvider` (the daemon gets these through a new `agents` option; production wiring
of real CLIs is Phase 1):

- `startAgent(agentId, prompt?)`: mints a new token (old one stops working, §1.6), records
  `agent.state { provisioning, restarted, tokenHash }`, provisions the workspace (writes the config with
  the new token), starts the session with the resume prompt in `HQ_RESUME_PROMPT`.
- `recover()`: on daemon start — reconcile once, then run `planRecovery` and execute it.
- PR poller: reconcile + gate flow every `pollMs` (default 2 s; tests use less).

**Test-only daemon entry** (`daemon/src/testing/main-fake.ts`, built to `dist/testing/main-fake.js`):
starts a real daemon process wired with the fake agent, the child-process session host and the local
bare provider from a JSON file — so P0-12 can hard-kill a real daemon. `main.ts` stays free of test
wiring.

## Files

core: `projections/actions.ts`, `flow/{reconcile-prs,gate-flow}.ts`, `recovery/plan.ts`; shared:
`ports.ts` (`PR.mergeSha`), `projections.ts` (`ActionRow`), `api.ts` (snapshot actions); daemon:
`agents/supervisor.ts`, `http/routes/actions.ts`, `storage/sqlite/projection-sink.ts` (actions),
`lifecycle/daemon.ts` (`agents` option), `testing/main-fake.ts`; adapters-git: `toPr` keeps `mergeSha`;
`docs/adr/0006-recover-only-agents-with-work.md`.

## Tests

- core unit: actions projection (open → resolved once); reconcile idempotent; new PR moves the task to
  checks; new push sends it back through checks; merged on the provider → `pr.merged` + done exactly
  once; title without a task id → PR recorded, no task change; gate flow pass → ready + merge action,
  fail → in progress; recovery plan for each agent status, with and without a task, stopped agent →
  task returned
- daemon: approve merge → bare `main` has the commit, task done, item resolved; conflict → 409 and item
  still open; deny → task in progress; resolved twice → 409; supervisor restart rotates the token (old
  token now 401) and starts a session; recovery after a "crash" restarts only agents with work; poller
  drives a fake agent's PR from `checks` to `ready_to_merge` with a merge item

## Dependencies

None.

## Implementation notes

- Every planned event in the core tests goes through a real projection engine, so the §2.1 rules are
  checked as well as the planning logic.
- The supervisor queues each project's work (poll, merge approval, recovery) so reading state and
  appending events never interleave; reconcile is idempotent on top of that.
- Approving checks the task is still `ready_to_merge` (a stale merge item after a new push is refused);
  the provider also refuses a head that moved since the checks.
- A restart kills any leftover session before starting the new one, and the new token is delivered by
  rewriting the workspace config (§2.6).
- ADR 0006 also lists `provisioning` (a restart cut short) as restartable.

## Results

core 13 new tests, daemon 5 integration tests with real fake-agent processes (approve, deny, merge
conflict, token rotation, crash recovery to a merged PR); 571 unit + 7 scenario tests pass.

## Independent review (PR #13) — all 9 findings fixed

1. **A merge could be approved for a head nobody checked** (the agent pushed and the provider saw the
   new head before HQ's next poll) → approve re-reads the provider and refuses if its head differs from
   the head HQ checked.
2. A PR merged/closed outside HQ could still send its task through checks and create a merge item that
   could never succeed → tasks move to checks only for an **open** PR, and checks/gates run only while
   the PR is open.
3. A merge done outside HQ left its merge item open forever → recording `pr.merged` also resolves the
   open merge item for that PR.
4. Approve was not atomic → approve and deny run in the project's work queue; the item is resolved even
   if recording the rest after a successful merge fails.
5. An agent with several active tasks was restarted once per task (token rotated, sessions killed) →
   one restart per agent, for the task it was furthest into.
6. A PR first seen while its task was still `assigned` never went to checks → PR rows now record the
   head their checks ran on (`checkedSha`, pullRequests projection v2); any open PR whose head is
   unchecked sends its task to checks, and a failed check does not loop on the same head.
7. Recovery warned for every unwired project on each start → only wired projects are recovered.
8. `stop()` did not wait for running work → it waits for the project queues before databases close.
9. Plain `Error`s in the test entry → `HqError`.

Results: core 181 tests, daemon 151, 576 unit + 7 scenario in total.
