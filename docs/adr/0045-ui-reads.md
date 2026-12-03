# ADR 0045: The reads the UI needs

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-3.md §4 (P3-01 part B)

## Context

The Phase 3 screens run `core`'s projections in the browser from one snapshot plus WebSocket deltas
(§1.16). The snapshot carried only seven projections; history (older events, delivered messages) had no
read at all (ADR 0008 promised a paged message read with the UI's feed); WebSocket events carried the
agent token hashes the snapshot strips (§1.13); the Lobby had no per-project figures or machine usage
across projects (§1.4); the audit view had no record of which passkey confirmed a decision.

## Decision

1. **Snapshot:** also `milestones`, `milestoneReviews`, `spec`, `teamProposals`, `approvedTeam`,
   `draftMilestones`, `draftTasks`, `planChanges`, `priorities`, `gateRuns`, `costs`, `signins`,
   `watchdog`, `settings` (singletons as the row or null). Internal bookkeeping (`taskNumbers`,
   `usageOffsets`) stays out.
2. **Redaction:** `redactEvent` (typed `ClientEvent` in `shared`, so clients cannot expect the hash) drops `tokenHash` from `agent.hired` and `agent.state` in every event a
   client receives (WebSocket and the events read), as `toAgentView` does for rows.
3. `GET /api/projects/:id/events?before=&limit=` (1–500, default 200): newest first, with `nextBefore`.
4. `GET /api/projects/:id/messages?agent=&thread=&before=&limit=` (1–500, default 100): the messages
   table (every message, delivered or not), newest first; `agent` matches sender or receiver; the cursor
   is the table's row order (stable while rows are updated; a rebuild of the table after a projection
   version bump renumbers it, so a client restarts its paging then).
5. `GET /api/projects` items gain `lobby` (agents working and total, open Inbox items, today's API
   spend, milestones completed / total); older clients read only the summary fields. A project whose
   database cannot be opened is listed without `lobby` rather than failing the whole list.
6. `GET /api/limits` and the WebSocket `limits` message (§2.3): agents running on this machine across the
   projects it runs and its limit, plus running agents per AI account. Accounts have no limit of their own
   yet, so `AccountUsage.maxAgents` is optional. The hub checks every 2 s (one computation for all
   sockets) and sends a socket the message on connect and whenever it changed.
7. **Audit:** `approval.confirmed { scope: "action" | "settings", actionId?, decision?, passkeyId }`,
   appended once a passkey confirmation is verified, before the decision runs; `ApprovalService.verify`
   returns the passkey's id (as `GET /api/passkeys` lists it, never key material). A confirmation does not
   imply an outcome: a decision refused after it (two tabs, a moved head) leaves the confirmation with no
   resolution, and the audit view pairs each confirmation with the item's resolution, if any.
8. The PR diff for the merge item moves to P3-05, which consumes it: it needs a `GitProvider` method
   (an interface change with its own ADR) and contract tests for GitHub, GitLab and the local provider.

## Consequences

- The browser's projection engine starts with everything the screens show; deltas keep it current.
- A per-account limit (§1.4 "Account limit") is still not configurable or enforced by the scheduler; it is
  listed as a Phase 3 follow-up in the plan.
