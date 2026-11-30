# ADR 0002: Projection snapshots, project.db schema version, project pause events

Date: 2026-11-30 · Status: Accepted · Phase plan: docs/plans/phase-0.md (OQ-4, OQ-7)

## Context

- Phase 0 needs "snapshot + replay" (§1.21) and recovery starts from "the latest snapshot + events since"
  (§2.5), but §1.5 defines no place to store snapshots.
- `global.db` has a `schema_version` table; `project.db` has none, yet it needs migrations too (§2.6).
- `npx kdsah-hq pause/resume` and the pause/resume API (§1.17, §2.3) change project state, and every
  state change must be an event (CLAUDE.md), but §1.5 lists no project pause events. The only record
  would be `projects.status` in `global.db`, which is not an event log.

## Decision

1. Add a `snapshots` table to `project.db` — one row per projection, overwritten each time a snapshot
   is taken; `version` is the projection's state format, so a format change forces a full replay:

   ```sql
   CREATE TABLE snapshots (
     projection TEXT PRIMARY KEY, last_event_id INTEGER NOT NULL,
     version INTEGER NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL
   );
   ```

2. Add `schema_version (version INTEGER NOT NULL)` to `project.db`, as in `global.db`.
3. Add two events: `project.paused { reason: user | emergency | budget }` and `project.resumed {}`.
   Pausing still sets `projects.status` in `global.db` for the lobby; the event is the source of truth
   for the project's own history and projections.

## Consequences

- The event catalogue has 32 types; `packages/shared` tests assert the §1.5 list plus these two.
- Snapshots are a cache: deleting the table only makes the next start slower (full replay).
- `snapshots` is not a projection of events and is excluded from "tables are projections".

## Spec sections changed

- §1.5 Data model: `snapshots` and `schema_version` in the `project.db` SQL; the two events added to
  "Event types (v1)".
