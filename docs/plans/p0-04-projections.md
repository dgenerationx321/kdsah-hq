# P0-04 Projections, state machines, snapshot + replay

Spec: full-project.md §1.5 (tables are projections), §2.1 (task and agent state machines), §2.2
(`Projection<S>`), §2.5 (rebuild from latest snapshot + events since), ADR 0002 (snapshots).
Phase plan: docs/plans/phase-0.md → P0-04.
Goal: pure projections for tasks, agents and pull requests that enforce §2.1 at append time, are kept
in memory, written through to the §1.5 tables in the same transaction as the event, snapshotted every
N events, and rebuilt on start from snapshot + tail — proven equal to a replay from zero.
Branch: `feat/p0-projections`
Status: In review (approved 2026-11-30, D1–D3 accepted)
Stopped at / next step: implemented, all checks green locally; PR open. Next: P0-05 daemon lifecycle.

## Design

### How projections hook into appends

P0-03 left `guards` (run before insert) as the extension point. Projections need more: they must see
the **stored** event (id, `at`), write table rows **in the same transaction**, and update in-memory state
**only after commit**. So `guards` is replaced (internal core API, no users yet) by participants:

```ts
interface AppendParticipant {
  stage(stored: readonly StoredEvent[]): void; // inside the transaction, after insert; throw to reject
  commit(): void; // after commit, before subscribers
  abort(): void; // after rollback
}
```

An illegal event makes `stage` throw `HqError('ILLEGAL_TRANSITION')`; the transaction rolls back, so
the event, its table rows and any snapshot vanish together, and in-memory state is untouched.

### Projection engine (`core`)

`createProjectionEngine({ storage, sink?, registrations, logger? })`

- `registrations`: a record such as `{ tasks, agents, pullRequests }`, each
  `{ projection: Projection<S>, initial: S, version: number }`. §2.2 `Projection<S>` is unchanged; the
  initial state and format version live in the registration (noted in P0-02).
- State shape: every Phase 0 projection state is an immutable `Record<id, Row>`, so the engine can diff
  by reference and JSON-serialize snapshots.
- `participant` — `stage` applies the batch to staged copies (the pure `apply` throws on illegal
  transitions), sends changed rows to the `sink`, writes a snapshot through `storage.putSnapshot` when
  `snapshotEvery` events have passed; `commit` promotes staged state; `abort` drops it.
- `rebuild()` — per projection: load its snapshot; if missing or `version` differs, start from
  `initial` at event 0 and tell the sink to replace all rows; then apply `since(lastEventId)`.
- `state(name)` — typed read access for later tasks (API snapshot, recovery, scheduler).
- `replayFromZero(registrations, events)` — pure helper for tests and a future `doctor --verify`.

### `ProjectionSink` (port defined in core, implemented in daemon)

`write(name, { upserts, deletes })` and `replaceAll(name, rows)`. The daemon's SQLite sink maps
`tasks → tasks`, `agents → agents`, `pullRequests → pull_requests` (JSON columns for `needs`/`files`).
It lives in core, not shared, because only core calls it and the daemon already depends on core.

### State machines (§2.1)

**Tasks** — events that move a task: `task.created` (new, `todo`), `task.assigned` (`todo → assigned`,
sets assignee and branch), `task.status` (all other moves; its `from` must equal the current status,
so a stale writer is rejected), `task.reverted` (`done → reverted`). Legal `task.status` moves:

| From                                                                                | To                                                                 |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `assigned`                                                                          | `in_progress`; `todo` (agent lost — assignee cleared, branch kept) |
| `in_progress`                                                                       | `checks`; `todo` (agent lost)                                      |
| `checks`                                                                            | `in_progress` (fail), `gates` (pass)                               |
| `gates`                                                                             | `in_progress` (changes requested), `ready_to_merge`                |
| `ready_to_merge`                                                                    | `done` (merged); `in_progress` — **D1**                            |
| `reverted`                                                                          | `todo`                                                             |
| any active (`todo`, `assigned`, `in_progress`, `checks`, `gates`, `ready_to_merge`) | `blocked` (remembers where it came from)                           |
| `blocked`                                                                           | back to the state it came from only                                |
| any non-final (active or `blocked`)                                                 | `cancelled`                                                        |

`done` and `cancelled` are final except `done → reverted`. Also tracked on the task row: `prNumber`
(from `pr.opened` with a `taskId`), `rounds` (+1 on each `gate.failed` for its PR), `updatedAt`.
Creating an existing task, or moving an unknown one → `ILLEGAL_TRANSITION` with a plain message
("Task M1-T01 is done; it cannot move to checks").

**Agents** — `agent.hired` creates the agent in `provisioning` (duplicate id rejected). `agent.state`
moves it — **D2**: any move is allowed except out of `stopped` (final), and `paused` must carry a
`reason`. `restarted: true` with a `tokenHash` rotates the stored hash. `stoppedAt` set on `stopped`.

**Pull requests** — `pr.opened` creates the PR, or updates `headSha`/`title` when it is still open (a
new push); `pr.opened` for a merged/closed PR is rejected. `pr.merged` requires `open` → `merged`, so a
second `pr.merged` for the same PR is rejected (backs the gate invariant "exactly one `pr.merged`").

**D3** — `task.assigned` and `task.reverted` are themselves the transitions; no extra `task.status`
event accompanies them.

## Files

- `packages/core/src/events/event-store.ts` — `guards` → `participants` (`AppendParticipant`)
- `packages/core/src/projections/machines.ts` — task transition table + helpers (pure data)
- `packages/core/src/projections/tasks.ts`, `agents.ts`, `pull-requests.ts` — `Projection` + row types
- `packages/core/src/projections/engine.ts` — `createProjectionEngine`, `ProjectionSink`,
  `ProjectionRegistration`
- `packages/core/src/projections/replay.ts` — `replayFromZero`
- `packages/core/src/projections/index.ts` — `PHASE0_PROJECTIONS` registrations (snapshotEvery 500)
- `packages/daemon/src/storage/sqlite/projection-sink.ts` — SQLite `ProjectionSink`
- Tests next to each file

## Tests

Core:

- **Transition table, exhaustive:** for every `(from, to)` pair of task states, `task.status` is accepted
  exactly when the table allows it (table-driven, so a missing or extra edge fails).
- Blocked returns only to its origin; agent lost clears assignee and keeps branch; cancelled and done
  are final; `from` mismatch rejected; unknown task rejected; duplicate create rejected.
- `prNumber` and `rounds` tracking; agent rules (stopped final, paused needs reason, token rotation);
  PR rules (new push updates head, second merge rejected).
- Engine with the in-memory store: illegal event → no event stored, no sink write, state unchanged,
  subscribers see nothing; legal batch → sink gets only changed rows; snapshot written at the interval;
  `rebuild()` from a snapshot + tail; snapshot with an old `version` → full replay + `replaceAll`, logged.
- **Property test (fast-check):** random sequences drawn from a pool of legal and illegal events are fed
  through the engine (illegal ones rejected); for random `snapshotEvery`, state after
  `rebuild()` (snapshot + tail) equals `replayFromZero` over the stored events.

Daemon (real SQLite):

- appending through the event store with the engine participant fills the `tasks`, `agents` and
  `pull_requests` tables; an illegal event leaves no event row and no table change
- close, reopen, `rebuild()` → same in-memory state as before and as `replayFromZero`
- `replaceAll` after a version bump rewrites the tables

## Acceptance

- `pnpm lint && pnpm typecheck && pnpm test` green locally and in CI.
- Changeset for core and daemon. ADR 0003 and the §2.1 edit if D1 is accepted.

## Dependencies

| Package    | Version            | Licence | Why                                                                 |
| ---------- | ------------------ | ------- | ------------------------------------------------------------------- |
| fast-check | 4.11.0 (dev, root) | MIT     | Property test for snapshot + tail == replay (planned in phase-0.md) |

## Decisions for you

- **D1 — `ready_to_merge → in_progress`.** §2.1 has no way back once a task is ready to merge, but P0-11
  needs one when you deny the merge action ("changes needed"). Proposal: allow it, record it in
  **ADR 0003**, and add the edge to the §2.1 diagram. Alternative: denying leaves the task in
  `ready_to_merge` until someone cancels it.
- **D2 — agent moves are permissive.** §2.1 lists agent states but no edges, and agent state mostly comes
  from hooks, which are fire-and-forget and can arrive late or not at all. A strict table would reject
  real events. Only `stopped` is final and `paused` needs a reason.
- **D3** — as above (no paired `task.status` for `task.assigned` / `task.reverted`).
- **Not in this task:** cross-projection checks (e.g. "the assigned agent exists and has the task's
  role") — the scheduler guarantees them in Phase 2; projections only check their own state.

## Risks

- A change to projection logic can make old events replay as illegal → `rebuild()` stops with
  `HqError('INTERNAL')` naming the event id instead of silently diverging; projection `version` bumps
  force a clean replay.
- Commit failing after `stage` (e.g. disk full at commit): the transaction rolls back and `abort()`
  drops staged state, so memory never runs ahead of the database.

## Implementation notes

- `guards` → `participants` (`stage` / `commit` / `abort`) as planned; `abort` also runs when commit
  itself fails, so memory never runs ahead of the database.
- Paged reading moved to `core/src/events/read.ts` (`readEvents`), shared by `since()` and `rebuild()`.
- `ProjectionSink` is typed per projection (`{ tasks?: { write, replaceAll }, … }`), so the daemon sink
  gets `TaskRow[]` etc. without casts.
- The engine refuses to stage before `rebuild()` (`INTERNAL`), so an un-rebuilt engine can never write
  wrong rows.
- **The first property test was too weak.** A run showed a median of 2 stored events and no task ever
  past `assigned`: random `from/to` pairs almost never match the current state, and fast-check's default
  `size: "small"` keeps arrays short whatever `maxLength` says. The generator now produces _intents_
  (follow a random legal edge, take the happy-path step, or a fixed/random event) turned into events from
  current state, with `size: "large"`. The test itself asserts coverage: some history longer than 40
  events, and every one of the 10 task states reached. Mutation check: snapshotting the pre-batch state
  makes 2 tests fail.
- ADR 0003 written; §2.1 diagram has `ReadyToMerge --> InProgress`.

## Results

`pnpm lint` clean · `pnpm typecheck` clean · `pnpm test`: 20 files, 357 tests (core 156 incl. 100
transition-table cases and a 300-run property test; daemon 24).

## Follow-ups

- Cross-projection checks (assigned agent exists and has the task's role) — scheduler, Phase 2.
- `doctor --verify` can use `replayFromZero` to compare tables with a full replay (Phase 3 CLI polish).

## Independent review (PR #6) — all 9 findings fixed

1. `rounds` counted every failing gate → now `max(rounds, event.round)`, once per round.
2. Failed checks did not count → they do: checks failures are `gate.failed { gate: "checks" }` (P0-02 D1).
3. A new push (`pr.opened` without `taskId`) erased the PR's task link → kept.
4. `reverted → todo` kept assignee/branch/PR/rounds → fresh attempt clears them, rounds 0.
5. A blocked task could not return to todo when its agent was lost → allowed when blocked from
   `assigned`/`in_progress` (§2.1).
6. A damaged snapshot crashed rebuild with a raw `SyntaxError` → full replay + table rewrite, logged.
7. No registrations → `Math.min()` gave `Infinity` → guarded.
8. Tables were rewritten on every start when no snapshot existed yet → only on version mismatch or a
   damaged snapshot (sentinel test proves the table is left alone otherwise).
9. `sessionId` outlived the session → dropped on `offline`/`stopped`.

Regression tests in `review-fixes.test.ts` and `projection-sink.test.ts`; 6 of them fail on the
pre-fix code. Total now 367 tests.
