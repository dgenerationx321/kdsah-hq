# ADR 0007: Access request/grant events, agent sign-in event, remaining MCP tool inputs

Date: 2026-12-01 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-01)

## Context

- §1.7 says network grants "are events with expiry; expired grants are removed automatically", and
  §1.8's `request_access` covers domains, secrets and accounts, but §1.5's event list has no event for a
  request, a grant or its removal. Without them the grant state could not be rebuilt from the log.
- §1.6's "Sign in agents" queue ticks each agent green when its first CLI login is done; that is a
  state change, so it needs an event too.
- §2.4 defines inputs for six tools; §1.8 lists more (`get_my_task`, `set_my_status`, `check_inbox`,
  `ask_user`, `read_plan`, `list_workers`, `set_priority`) without input shapes. Every MCP input must be
  validated with zod (CLAUDE.md).
- The `PreToolUse` guard (P1-04) needs to record what it decided and why, for the timeline and audit.

## Decision

1. New events:
   - `access.requested { requestId, actionId, agentId, taskId?, kind: domain|secret|account, value,
reason }` — `value` must fit its kind: a bare domain, a secret **name** (`^[A-Z][A-Z0-9_]*$`, never a
     value) or an account provider.
   - `access.granted { grantId, requestId?, kind, value, scope: hour|agent|project, agentId?, expiresAt? }`
     — `agentId` is required unless the scope is `project` (then it must be absent); `expiresAt` is
     required for `hour`.
   - `access.revoked { grantId, reason: expired|user }` — the expiry sweeper appends it, so projections
     never read the clock. A denied request is the existing `action.resolved { resolution: denied }`.
   - `account.signin { agentId, accountId, status: needed|started|done|failed, detail? }`.
2. `tool.used` gains optional `decision: allowed|denied` and `rule` (a lowercase rule id).
3. Inputs for the §1.8 tools §2.4 leaves out: `get_my_task {}`, `set_my_status { text ≤120 }`,
   `check_inbox { limit 1–50 = 20 }`, `ask_user { question 10–2000, options ≤6 = [], taskId? }`,
   `read_plan { milestoneId? }`, `list_workers {}`, `set_priority { taskIds: unique, 1–200 }`. The planner
   tools without §2.4 shapes (`create_milestone`, `update_task`) get theirs with the planner in Phase 2.
4. `POST /api/accounts` body `{ provider, kind, label, secret?, baseUrl? }`: kinds per provider follow
   §1.5's comments; `subscription` and `oauth` carry no secret (the CLI keeps that login); `baseUrl` is
   for self-hosted GitLab only and must be https.

## Consequences

- Grants and sign-in state are rebuildable from events; the Inbox, Settings → Network and the audit
  view (§1.13) read them from projections (P1-02, P1-10).
- The `value` field accepts only a name-shaped string for secrets, which keeps the request flow
  from carrying secret values by design. It cannot tell an all-caps value from a name, and `reason`
  and `detail` are free text, so HQ writes `account.signin.detail` only from redacted CLI output and
  agents are told never to paste values (role file, Phase 2).

## Spec sections changed

§1.5 (event types; `accounts.base_url` for self-hosted GitLab), §2.4 (note on the remaining tool
inputs), §2.3 (accounts body). Follow-up for P1-05/P1-13: per-project git tokens (§1.4 "per project
(fine-grained) or one global token") need a project link on accounts; added with the accounts API.
