# P1-02 Messages, access requests and grants projections

Spec: full-project.md §1.5 (`messages`), §1.6 (waking an idle agent: queued messages, delivered by
`check_inbox` or the Stop hook), §1.7 (request flow, grants with expiry), §1.12 (structured messages),
§2.3 (snapshot = full projections); ADR 0007. Phase plan: docs/plans/phase-1.md P1-02.
Goal: pure, replayable state for messages and for access requests/grants, so the Team MCP tools (P1-03)
and the network layer (P1-10) only add behaviour on top.
Branch: `feat/p1-messages-inbox`
Status: In review (autonomous mode), review fixes in
Stopped at / next step: PR, independent review, CI; then P1-03.

## Design

- `messages` projection: `message.sent` queues a row; `message.delivered` marks it delivered exactly
  once, only to the agent it was for (`lead` is a role, so any agent may receive a lead message; `user`
  and `hq` messages are never delivered to an agent). Written through to the §1.5 `messages` table;
  a delivered message is **settled** (ADR 0008): its final row stays in the table, it leaves memory and
  snapshots, so the in-memory state is the undelivered queue only.
- `accessRequests` projection: `access.requested` → pending; a grant naming the request → granted
  (kind, value and agent must match what was asked); `action.resolved { denied }` on the request's
  Inbox item → denied; decided once. Approvals are carried by the grant itself.
- `grants` projection: `access.granted` → active; `access.revoked` → revoked once with its reason.
  Revoked grants stay for the audit view (§1.13).
- Access requests and grants have no §1.5 table: they live in snapshots and memory (ADR 0007).
- `PHASE0_PROJECTIONS` becomes `HQ_PROJECTIONS` (now seven projections); `withSnapshotEvery` maps over
  all of them. The project snapshot API returns the three new states.

## Tests

Pure projection tests (delivery rules, decision rules, mismatched grants, duplicates, unknown ids);
sink test (messages table written in the append transaction, access state in memory); the
snapshot + tail = replay property test now generates message/access events and compares every
projection; the gate's snapshot check covers all projections.

## Files

`packages/shared/src/{projections.ts, api.ts}`, `packages/core/src/projections/{messages.ts, access.ts,
index.ts, messages-access.test.ts, engine.test.ts}`, `packages/daemon/src/storage/sqlite/{projection-sink.ts,
projection-sink.test.ts}`, `packages/daemon/src/http/routes/projects.ts`, renames of
`PHASE0_PROJECTIONS`, `tests/scenario/gate-checks.ts`.

## Review fixes (independent review, nothing blocking)

1. Messages would have kept all history in memory and snapshots (O(n) appends, huge synchronous
   snapshots): settled rows (ADR 0008) — the engine writes a settled row's final value to its table,
   then drops it from memory and snapshots; a table rewrite after a format change keeps settled rows
   (mutation-checked test).
2. A `lead` message may be delivered to any agent here (the projection cannot see roles): P1-03 must
   only append `message.delivered` for `lead` messages when the caller is the lead, with a test.
3. Two requests can no longer share one Inbox item, so a denial always reaches exactly one request.
4. `access.revoked { expired }` is refused for a grant without an expiry or before its expiry time.

## Second review (fix delta, one blocking finding — fixed)

5. **Blocking:** a delivered (settled) message's id could be reused, overwriting history and able to
   break a later rebuild. The messages sink now refuses it inside the append transaction (mutation-
   checked test); table rewrites keep the last value per id.
6. Messages to `user`/`hq` are settled at once, so memory holds only the agents' queue; pruning checks
   only rows that changed (no cost for appends that do not touch messages).
7. The snapshot's `messages` is the open queue; a paged history endpoint comes with the message feed.
