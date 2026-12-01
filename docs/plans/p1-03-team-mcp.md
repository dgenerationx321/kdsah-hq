# P1-03 Full Team MCP: ACL table, Phase 1 tools, identity checks

Spec: full-project.md §1.6 (agent identity, waking an idle agent), §1.8 (tools, who may call, tools the
lead never gets, Stop hook delivers queued messages), §1.12 (structured messages), §1.13 (impersonation),
§2.1 (`needs_input` for an open `ask_user`), §2.3 (hook/MCP token rules, actions route), §2.4 (schemas,
one ACL table, plain-sentence errors); ADR 0007, ADR 0008. Phase plan: docs/plans/phase-1.md P1-03.
Goal: every §1.8 tool has its ACL row; the Phase 1 tools work end to end; identity can never be borrowed.
Branch: `feat/p1-team-mcp`
Status: In review (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-04.

## Design

- **ACL (`daemon/mcp/acl.ts`)** — one row per §1.8 tool. Workers = frontend-dev, backend-dev, qa,
  security-engineer, reviewer. `submit_gate_report` = qa, security-engineer, reviewer. Lead-only:
  `list_workers`, `create_milestone`, `create_task`, `update_task`, `propose_team`, `set_priority`.
  All: `set_my_status`, `check_inbox`, `send_message`, `ask_user`, `request_access`, `read_plan`. The
  §1.8 "never for the lead" list (create/stop agents, budgets, network/secret grants, merge) has no tool
  at all; a test asserts no such tool exists.
- **Registered now:** `get_my_task`, `set_my_status`, `write_handoff`, `check_inbox`, `send_message`,
  `ask_user`, `request_access`, `read_plan`, `list_workers`. Planner/gate tools (Phase 2) keep their
  ACL rows and are not advertised.
- **`send_message`** → `message.sent` (from the caller; `to` = an agent id of this project, `lead` or
  `user`; a new thread unless `threadId` names a thread the caller is part of). Sending to yourself or
  to a stopped/unknown agent is refused in plain words. If the recipient is idle with a live session,
  HQ writes the one fixed wake nudge (§1.6) through the session host.
- **`check_inbox`** → the caller's undelivered messages (to its id, or to `lead` when it holds the lead
  role — the P1-02 review rule), newest thread first, capped by `limit`; each returned message is
  marked `message.delivered { via: check_inbox }` in the same append.
- **Stop hook** → same delivery `via: stop_hook`; when there are messages, the hook answers with a
  "continue" decision carrying them (Claude Code `decision: block` + `reason`; P1-04 normalises per CLI).
- **`ask_user`** → one append: `message.sent` (agent → user, kind `question`, new thread),
  `action.created { kind: question, ref: thread:<id> }`, `agent.state needs_input (ask_user)`.
- **Answering** → `POST /api/projects/:id/actions/:actionId` with `decision: answer, payload: { text }`:
  `action.resolved { answered }` + `message.sent` (user → agent, kind `decision`, same thread) + nudge.
  The actions route dispatches by item kind (merge → supervisor; question → answer; others refused
  until their task lands).
- **`request_access`** → `access.requested` + `action.created { kind: access }` (resolution is P1-10).
- **`read_plan`** → milestones + tasks, read-only. Adds a small `milestones` projection
  (`plan.created`, `milestone.completed`) — pure, versioned, no table rewrite needed (§1.5 table exists).
- **`list_workers`** (lead) → team members with role, CLI, status and load (active task count).
- **Identity:** a test matrix proves agent A's token never acts as B or the lead, whatever headers,
  URL agent id, tool arguments or `to`/`from` fields say; stopped agents and other projects' tokens
  are refused on MCP and hooks.
- **Storage:** project.db migration 2 adds `idx_messages_thread (thread_id, at)` and
  `idx_messages_inbox (to_id, delivered_at)` for history and inbox reads (ADR 0008).

## Tests

ACL completeness and lead-never list; each tool's happy path and refusals over real MCP (SDK client
against the daemon); Stop-hook delivery; ask_user → answer → message + nudge; request_access → Inbox
item; read_plan/list_workers shapes; impersonation matrix; migration 2 on an existing v1 database.

## Review fixes (independent review, nothing blocking)

1. `request_access` titles are shortened to the 200-character limit and a reason over 2000
   characters is refused in plain words (no "Event is not valid" for fields the agent never sent).
2. The Stop hook hands messages over only to an agent HQ has not paused, flagged or stopped; a paused
   agent is never told to keep working.
3. `ask_user` never replaces a state HQ set (paused, stuck); the question is still opened.
4. Delivery is exactly once, documented in ADR 0008 (agent CLI timeouts set in P1-08/P1-09).
5. Messages carry `seq` (the `message.sent` event id), so order within a millisecond is the sending
   order; messages projection v2.
6. Daemon-level test: `send_message` and an answer both wake the idle recipient (mutation-checked).
