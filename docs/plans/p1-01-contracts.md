# P1-01 `shared`: Phase 1 events, config schemas, MCP tool schemas

Spec: full-project.md §1.5 (events, accounts), §1.6 (accounts, sign-in queue), §1.7 (grants), §1.8
(tools), §2.3 (`POST /api/accounts`), §2.4 (MCP schemas). Phase plan: docs/plans/phase-1.md P1-01.
Goal: the shared contracts every later Phase 1 task builds on, so P1-02…P1-16 only add behaviour.
Branch: `feat/p1-contracts`
Status: In review (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-02.

## What

- `events/access.ts` (ADR 0007): `access.requested`, `access.granted`, `access.revoked`,
  `account.signin`; value-fits-kind check (bare domain / secret **name** / account provider); scope
  rules (agent required unless project-wide; expiry required for one-hour grants).
- `tool.used` + optional `decision` and `rule` for the `PreToolUse` guard (P1-04).
- `mcp.ts`: inputs for `get_my_task`, `set_my_status`, `check_inbox`, `ask_user`, `read_plan`,
  `list_workers`, `set_priority`; the daemon's `set_my_status` now uses the shared schema.
- `accounts.ts`: `ConnectAccountSchema` (kinds per provider, secretless `subscription`/`oauth`,
  https-only `baseUrl` for self-hosted GitLab), `AccountSummarySchema` (never the secret).
- `network.yaml` schema already existed (Phase 0); unchanged.

## Not here

Projection handling for the new events: the actions/messages projections take access requests in
P1-02 and the grants projection comes with P1-10. Until then projections ignore these events (they
are never appended before those tasks).

## Tests

Event catalogue = §1.5 + ADR 0002 + ADR 0007; a fixture per event (round-trip, strict fields); value/
scope rules with plain-sentence reasons; secret values refused; account body rules per provider; MCP
input defaults and messages.

## Files

`packages/shared/src/{events/access.ts, events/access.test.ts, events/index.ts, events/task.ts,
events/events.test.ts, testing/event-fixtures.ts, mcp.ts, mcp.test.ts, accounts.ts, accounts.test.ts,
index.ts}`, `packages/daemon/src/mcp/tools.ts`, `docs/adr/0007-access-events-and-mcp-inputs.md`,
`docs/full-project.md`.

## Review fixes (independent review, nothing blocking)

1. `baseUrl` refuses user names, passwords, queries and fragments (a token could hide there).
2. A value that does not fit its kind is reported with the formatter's plain sentence (`sentenceFor`
   is exported from `errors.ts`); the account test asserts the whole sentence.
3. `expiresAt` must be absent unless the scope is `hour`, so a stray expiry cannot end a permanent grant.
4. Plan text aligned with ADR 0007 (`access.revoked`, denial via `action.resolved`).
5. §1.5 `accounts` gets `base_url`; the global.db migration and per-project git tokens land with the
   accounts API in P1-05.
6. Plain-sentence messages for `secret` and `ask_user.options`; a blank secret is refused.
7. ADR 0007's secrets wording made precise; `account.signin.detail` comes only from redacted output.
