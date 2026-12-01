# ADR 0008: Settled projection rows — bounded memory for history-heavy projections

Date: 2026-12-01 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-02)

## Context

- Every projection holds its whole state in memory, is copied on each change, diffed for its table
  and written whole into a snapshot (ADR 0002). That is right for tasks, agents and PRs, which stay
  small, but not for messages: every message ever sent, with bodies up to 4,000 characters, would live
  in memory and in every snapshot, making each append O(n) and a snapshot of a busy project tens of
  megabytes written synchronously inside the append transaction (§1.16 performance budgets).
- What the daemon needs in memory is the **queue** (undelivered messages, §1.6); history is read from
  the §1.5 `messages` table.

## Decision

1. `ProjectionRegistration` (core's registration around the §2.2 `Projection`, which is unchanged) gets
   an optional `settled(row)` predicate, built with `settledWhen<Row>(...)`.
2. When a row becomes settled, the engine first writes its final value through the projection's table
   sink (inside the append transaction, as for any change), then drops it from memory and from
   snapshots. The sink never receives a delete for it, so the table keeps it.
3. Replay (snapshot + tail, or from zero) applies the same pruning, so the in-memory state is
   identical either way. When a table must be rewritten from events (format change or damaged
   snapshot), rows settled during that replay are passed to `replaceAll` together with the open rows.
4. Only projections with a table may settle rows. `messages` settles a row when it is delivered, and
   at once when it is addressed to `user` or `hq` (it is never delivered to an agent session), so
   memory holds only the agents' queue.
5. A settled row is no longer in memory, so the projection cannot see that its id is taken. The table
   is the record of settled rows and enforces it inside the append transaction: the messages sink only
   updates a stored message while it is still open, and refuses (`ILLEGAL_TRANSITION`, the append is
   rolled back) a new message whose id belongs to a settled one. A table rewrite keeps the last value
   per id, so an old log can never block a rebuild.
6. Pruning checks only rows that changed in that append (and nothing when the projection's state did
   not change), so appends that do not touch messages cost nothing extra.

## Consequences

- Memory and snapshot size for messages are bounded by undelivered messages, not by history.
- A second `message.delivered` for a delivered message is reported as "does not exist or was already
  delivered" (the row is no longer in memory); it stays illegal.
- Thread and history reads (`check_inbox` context, UI) query the `messages` table; P1-03 adds the
  index it needs (`messages(to_id, delivered_at)` / `thread_id`). The project snapshot's `messages`
  is the open queue only; a paged history endpoint over the table comes with the UI's message feed.

- Delivery is **exactly once**: `message.delivered` is appended in the same call that hands the
  messages over (`check_inbox` result, Stop-hook reply). If that response is lost on the way to the
  agent, those messages are not offered again; the agent CLIs' hook and MCP timeouts are set well
  above the daemon's response time (P1-08/P1-09). At-least-once delivery would trade this for
  duplicates in the agent's context, which is worse for agents that act on messages.

## Spec sections changed

§1.16 (note under projections and snapshots).
