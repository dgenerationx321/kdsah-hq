# P0-09 Agent tokens, hook receiver, thin Team MCP

Spec: full-project.md §1.6 (agent identity from its own token, stored as a hash, rotated on restart),
§1.8 (Team MCP tools, hooks and what HQ does on each), §1.13 (impersonation), §2.3 (`/hooks`, `/mcp`,
reject stopped agents), §2.4 (zod inputs, one ACL table, plain rejection reasons).
Phase plan: docs/plans/phase-0.md → P0-09 (OQ-1: thin slice of Phase 1).
Goal: agents talk to HQ only through hooks and the Team MCP server, identified by their own token; the
four Phase 0 tools work; every hook is validated and turned into events.
Branch: `feat/p0-agent-plumbing`
Status: In review (autonomous mode)
Stopped at / next step: implemented; PR open, review + CI, then merge. Next: P0-10 fake agent.

## Design

**Tokens** (`agents/tokens.ts`) — `mintAgentToken()` → `{ token, tokenHash }` (32 random bytes,
base64url; SHA-256 hex). Only the hash is stored (`agent.hired` / `agent.state.restarted`, D2 of P0-02).
**Identity** (`agents/identify.ts`) — `identifyAgent(registry, token)` hashes the bearer token and finds
the agent with that `tokenHash` across projects; a stopped agent or unknown token → no identity. The
URL's `:agentId` is never trusted on its own: it must equal the token's agent, else 403 (§1.13).

**Hooks** — `POST /hooks/:agentId/:event` (route `auth: agent`):

- 401 unknown/stopped token; 403 token of another agent; 404 unknown hook; 400 invalid payload.
- Payloads are zod-validated in Claude Code's shape (`session_id`, `transcript_path`, `cwd`,
  `hook_event_name`, `tool_name`, `tool_input`, `message`); unknown extra fields are ignored because
  CLIs add fields between versions (P1 contract tests pin versions).
- Mapping (§1.8): `SessionStart` → `agent.state idle` + session id; `UserPromptSubmit` → `working`;
  `PreToolUse` → allow (`{}`; enforcement is Phase 1); `PostToolUse` → `tool.used` with the agent's
  current task and a safe target; `Notification` → accepted (detection is Phase 1); `Stop` → `idle`
  (usage reading arrives with the adapters in P0-10/11); `SessionEnd` → `offline`. A state the agent is
  already in is not recorded again.
- `tool.used.target`: a file path relative to the agent's `cwd`, or a command cut to 120 characters with
  `key=value` secrets and long token-like strings replaced by `[REDACTED]`; never the full input/output.

**Team MCP** — `POST /mcp` (route `auth: agent`), MCP TypeScript SDK, Streamable HTTP in **stateless**
mode: each request gets a server whose tools are bound to the calling agent, so no session can be
reused by another agent. `GET`/`DELETE /mcp` → 405 with `Allow: POST`.

- `mcp/acl.ts`: one `tool → roles` table (§2.4). Workers = `frontend-dev, backend-dev, qa,
security-engineer, reviewer`. A call from a role not in the row returns a tool error with the reason.
- Tools (inputs from §2.4 where defined):
  - `get_my_task` (workers): the agent's active task with files, acceptance, branch and status; the
    first call on an `assigned` task records `task.status assigned → in_progress` (§2.1 "agent starts").
    No task → a clear "no task" result.
  - `set_my_status` (all): `{ text ≤ 120 }`, recorded as `tool.used { tool: "set_my_status", target }`
    (no dedicated event exists; the office reads the latest one).
  - `write_handoff` (workers): §2.4 `writeHandoff`; only for the agent's own task →
    `handoff.written` with the task's files.
  - `check_inbox` (all): returns no messages until messaging lands (Phase 2); kept so agents and the
    ACL test see the full Phase 0 tool set.

## Files

`packages/daemon/src/agents/{tokens,identify}.ts`, `hooks/{schemas,route,target}.ts`,
`mcp/{acl,tools,route}.ts`; `http/auth.ts` (export `bearerToken`), `http/server.ts` (register routes).

## Tests

- tokens: unique, hash matches, token never equals hash
- hooks: 401 / 403 (another agent's id in the URL) / 404 / 400; stopped agent rejected; each hook
  produces the right event once; `tool.used` target relative and redacted; tokens never in events
- MCP (real SDK client over HTTP): unknown token → 401; `tools/list` shows the four tools; ACL table
  covers every registered tool; a lead calling `get_my_task` gets the reason; `get_my_task` moves the
  task to `in_progress` once; `write_handoff` for another agent's task is refused; valid handoff
  recorded; stateless (two agents never see each other's data)

## Dependencies

| Package                   | Version | Licence | Why                                          |
| ------------------------- | ------- | ------- | -------------------------------------------- |
| @modelcontextprotocol/sdk | 1.32.2  | MIT     | Team MCP server over Streamable HTTP (§1.20) |

## Implementation notes

- The MCP transport runs stateless without a `sessionIdGenerator` (the SDK's stateless mode) and with
  JSON responses; each request builds a server bound to the caller.
- A tool error carries the reason and, for `HqError`s, a `Fix:` line, so an agent can correct itself.
- **Redaction bug caught by the tests:** the generic `auth…:` rule matched `Authorization: Bearer x`
  first and hid only the word "Bearer", leaking the token. Auth headers are now handled first, and the
  generic rule only matches names ending in token/key/secret/password (or exactly `auth`).

## Results

13 new tests (hooks 4, targets 1, tokens 1, MCP 7); 522 in total.

## Independent review (PR #11) — all 9 findings fixed

1. Session hooks could undo a budget/rate-limit pause (Stop → idle wiped the reason) → SessionStart,
   UserPromptSubmit and Stop only move agents in provisioning/signing_in/idle/working/offline;
   SessionEnd still marks any live agent offline (its session is gone).
2. On Windows a file on another drive was stored with its full host path → only workspace-relative
   paths are kept; anything else is cut to its last segments.
3. `--token abc`, `--with-token`, `-pSecret` and `scheme://user:pass@` were not redacted → patterns
   and tests added (and `mkdir -p` stays intact).
4. One project that could not be opened broke identity for every agent → skipped per project.
5. A failure after `reply.hijack()` left the MCP request hanging → connect before hijack; a failing
   request gets a JSON-RPC 500.
6. `write_handoff` accepted finished or not-yet-started tasks → only the caller's current, started task.
7. `GET`/`DELETE /mcp` answered 404 → 405 with `Allow: POST` (new `METHOD_NOT_ALLOWED` code).
8. `hook_event_name` was not checked against the URL → mismatch is a 400.
9. Plan/code drift → the hook schema now lives in `hooks/schemas.ts` as planned.

Also: the core purity lint test gets a 60 s timeout (its first ESLint run starts the TS project
service, which took 6.7 s on the Windows runner).

Results: 20 agent-plumbing tests, 529 in total.
