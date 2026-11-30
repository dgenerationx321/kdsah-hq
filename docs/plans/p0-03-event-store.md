# P0-03 Event store + SQLite storage adapter

Spec: full-project.md §1.5 (event store, project.db, WAL, Drizzle), §2.2 (`EventStore`), §2.8 (errors,
testing), ADR 0002 (snapshots, schema_version). Phase plan: docs/plans/phase-0.md → P0-03 (OQ-4, OQ-5).
Goal: an append-only event store in `core` (pure, over the `EventStorage` port) and its SQLite
implementation in `daemon`, proven by one contract test suite run against both an in-memory storage and
real SQLite.
Branch: `feat/p0-event-store`
Status: In review (approved 2026-11-30)
Stopped at / next step: implemented, all checks green locally; PR open. Next: P0-04 projections.

## Design

**Core event store** — `createEventStore({ storage, clock, logger?, guards? }): EventStore`

- `append(e, { actor, at? })`: validates with `parseEvent` (shared), runs guards, inserts in one
  `storage.transaction`, returns the `StoredEvent`. Sync, as §2.2 requires.
- `appendMany(es, { actor })`: all events validated first; one transaction; one `at` for the batch; any
  invalid event → nothing written, `HqError('EVENT_INVALID')` naming the index.
- `since(id, filter?)`: events with id > `id`, ascending, filtered by types and/or taskId. Returns a lazy
  iterable that reads **pages of 500 rows**, so no SQLite statement stays open while the caller works
  (better-sqlite3 forbids writing on a connection with an open cursor; a subscriber that appends while a
  caller iterates would otherwise crash).
- `subscribe(fn)`: called after commit, in id order, once per event. A throwing subscriber is logged and
  skipped; it never fails the append or other subscribers. An append made from inside a subscriber is
  queued and delivered after the current delivery finishes, so every subscriber still sees ids in order.
  Returns an unsubscribe function.
- `guards`: functions `(event, actor) => void` run inside the transaction before insert; throwing aborts
  it. Empty in this task. **P0-04 plugs the projection engine in here** to reject illegal transitions
  (`ILLEGAL_TRANSITION`) at append time without changing the `EventStore` interface.

**Storage port** (`EventStorage`, already in `shared/ports.ts` from P0-02):
`transaction(fn)` (nestable), `insertEvents(rows) → EventRow[]`, `readSince(afterId, filter)`,
`getSnapshot`, `putSnapshot`. One change: `readSince` gains a `limit` argument for paging.

**SQLite adapter** (`packages/daemon/src/storage/sqlite/`)

- `open-project-db.ts`: `openProjectDb(path)` — better-sqlite3, pragmas `journal_mode=WAL`,
  `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000`; runs migrations; returns the
  `EventStorage` plus `close()`.
  - Why `synchronous=NORMAL`: in WAL mode it survives a process crash (the gate kills the daemon with
    SIGKILL) and only risks the last commits on an OS crash or power loss; `FULL` adds an fsync per
    append. Recorded here as a decision; easy to change later.
- `schema.ts`: Drizzle table definitions for every §1.5 `project.db` table + `snapshots` +
  `schema_version` (ADR 0002). Drizzle gives typed queries; hot paths use prepared statements.
- `migrations.ts` + `migrate.ts`: migrations are plain SQL strings with a version number, applied in
  order inside one transaction each, tracked in `schema_version`. Migration 1 creates all tables and the
  three §1.5 indexes. **No drizzle-kit** — it adds a large dev toolchain for generating SQL we can write
  by hand. A test guards against drift: after migrating, every Drizzle table's columns match
  `PRAGMA table_info`.
- `event-storage.ts`: `EventStorage` over prepared statements (`INSERT … RETURNING id`, paged
  `SELECT … WHERE id > ? … ORDER BY id LIMIT ?`); `transaction` uses better-sqlite3's nestable
  transactions (savepoints when nested).
- Errors from SQLite are wrapped at this boundary: `HqError('STORAGE_FAILED', …)`, with
  `SQLITE_BUSY`/`SQLITE_FULL`/`SQLITE_CORRUPT` given plain messages and fixes. New codes:
  `STORAGE_FAILED`, `STORAGE_MIGRATION_FAILED`.

Projection tables (`agents`, `tasks`, `pull_requests` …) are created now but stay empty; P0-04 fills
them. `global.db` is P0-05.

## Files

- `packages/core/src/events/event-store.ts` — `createEventStore`
- `packages/core/src/events/subscribers.ts` — ordered, re-entrancy-safe delivery
- `packages/core/src/testing/memory-storage.ts` — in-memory `EventStorage` (nested transactions by
  copy-on-begin + rollback)
- `packages/core/src/testing/event-storage-contract.ts` — `describeEventStorageContract(name, factory)`:
  the shared test suite
- `packages/core/src/testing/index.ts` + `package.json` subpath export `@kdsah-hq/core/testing`
- `packages/shared/src/ports.ts` — `readSince(afterId, filter, limit)`; `SnapshotRow` unchanged
- `packages/shared/src/errors.ts` — two new codes
- `packages/daemon/src/storage/sqlite/{open-project-db,schema,migrations,migrate,event-storage,errors}.ts`
- Tests next to each file (below)

## Interfaces

`EventStore` exactly as §2.2. `EventStorage` as in P0-02 plus the `limit` argument.

## Tests

Core (in-memory storage, fake clock):

- append returns increasing ids and the given/clock `at`; `since(0)` returns all in order
- `since` filters by type, by taskId, by both; paging across 500-row boundaries returns every event once
- `appendMany` is atomic: one invalid event → none stored, error names its index
- a guard that throws aborts the append and nothing is stored or delivered
- subscribers: after-commit delivery, in order, unsubscribe works, a throwing subscriber is logged and
  others still run, re-entrant append from a subscriber is delivered after, in order
- a rolled-back outer transaction delivers nothing

Contract suite (run against memory storage in core and against SQLite in daemon): insert/read round-trip,
filters, paging, nested transaction rollback, snapshot put/get/overwrite.

Daemon (real SQLite in a temp dir):

- contract suite
- WAL mode and pragmas are set; reopening keeps all events
- migrations: fresh DB reaches the latest version; running again is a no-op; Drizzle schema matches
  `PRAGMA table_info` for every table; the three §1.5 indexes exist
- a SQLite error surfaces as `HqError('STORAGE_FAILED')` with a plain message (e.g. read-only file)
- iterating `since()` while appending from inside the loop does not throw (paging)
- performance (budgets loose for CI): 10,000 `appendMany` events < 2 s; 10,000 single `append` calls
  < 15 s; reading 10,000 events < 1 s

## Acceptance

- `pnpm lint && pnpm typecheck && pnpm test` green locally and in CI on all four jobs (better-sqlite3
  prebuilds load on macOS, Windows, Ubuntu and the bare Linux container without build tools).
- `core` still passes the purity lint rule (no SQLite import in `core`).
- Changeset for `@kdsah-hq/core`, `@kdsah-hq/daemon`, `@kdsah-hq/shared`.

## Dependencies (`packages/daemon`)

| Package               | Version     | Licence    | Why                                                                                                        |
| --------------------- | ----------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| better-sqlite3        | 13.2.0      | MIT        | SQLite driver (§1.20). Ships N-API prebuilds for darwin/linux/linuxmusl/win32 x64+arm64, no install script |
| drizzle-orm           | 0.45.4      | Apache-2.0 | ORM required by §1.5, keeps a later Postgres/MySQL switch possible                                         |
| @types/better-sqlite3 | 9.6.0 (dev) | MIT        | Types; the driver ships none. API surface unchanged in 13.x (checked)                                      |

Not added: drizzle-kit (see above). `node:sqlite` stays the fallback behind the same port if a prebuild
ever fails.

## Risks

- `@types/better-sqlite3` lags the driver by major versions → typecheck catches mismatches; fall back to
  a small local declaration file if needed.
- Paging changes `since()` from a single snapshot read into several reads: events appended during
  iteration may appear in later pages. Acceptable — ids are monotonic and readers handle "more events"
  anyway (WS `resume-from`, projections). Documented on the method.
- Windows file locking on temp DBs in tests → close every DB in `afterEach`.

## Implementation notes

- **pnpm 12 blocks native build scripts by default** and failed the install on better-sqlite3's
  `binding.gyp`. The prebuilt binary loads without building, so `pnpm-workspace.yaml` sets
  `allowBuilds: { better-sqlite3: false }` (commented). No C++ toolchain is needed anywhere.
- `readSince` returns an array page (`EventRow[]`) instead of an iterable; paging lives in the event
  store's `since()` generator. New `EventFilter` type in `shared/ports.ts`.
- `@kdsah-hq/shared/testing` (event fixtures) and `@kdsah-hq/core/testing` (memory storage, contract
  suite) are new subpath exports, so the daemon runs the same contract suite.
- **Dropped test:** "a rolled-back outer transaction delivers nothing". The event store opens the
  outermost transaction itself, so no caller-owned outer transaction exists in this design. If one is
  ever added (e.g. a daemon command wrapping several appends), delivery must move to after the outer
  commit; noted as a follow-up.
- Branded ids caught a test passing a plain string as an actor — Vitest does not typecheck, `tsc` did.

## Results

`pnpm lint` clean · `pnpm typecheck` clean · `pnpm test`: 16 files, 224 tests (core 27, daemon 20) ·
contract suite passes on memory and SQLite · 10k batch + 10k single appends + 20k reads: 3.7 s total
on Windows.

## Follow-ups

- If a caller-owned transaction around several appends is introduced, defer subscriber delivery until
  the outermost commit.
- `global.db` and the `~/.kdsah-hq` layout: P0-05.
