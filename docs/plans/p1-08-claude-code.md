# P1-08 Claude Code adapter + hook bridge

Spec: full-project.md §1.6 (agent runtime, accounts, waking), §1.8 (hooks table), §1.14 (usage from
`transcript_path`), §2.2 (`AgentAdapter`), §2.6 (workspace); OQ-10 (fixtures from official docs now,
real recordings at the gate run); ADR 0014, ADR 0015.
Goal: HQ can launch a real Claude Code agent in a workspace with its hooks, its own Team MCP token and
its role, and can read its usage, sign-in errors and rate limits.
Branch: `feat/p1-claude-code`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-09.

## Design

- **Config outside the worktree (ADR 0015):** the adapter writes `.git/kdsah-hq/claude/settings.json`
  (hooks), `.git/kdsah-hq/claude/mcp.json` (Team MCP over Streamable HTTP with the agent's own token)
  and `.git/kdsah-hq/agent.json` (the bridge's URL, agent id and token), all mode 600, and launches
  `claude --settings … --mcp-config … --strict-mcp-config`. Nothing is written where git can track it
  (a repo's own `.mcp.json` or `.claude/settings*.json` stay untouched, ADR 0014), and only HQ's MCP
  server is loaded — a repo's MCP servers would be unreviewed code and network access.
- **Role:** the hook bridge answers `SessionStart` with `additionalContext` = `.kdsah-hq-role.md` (plus
  `HQ_RESUME_PROMPT` when the supervisor set one), so the role is present after start, resume, `/clear`
  and compaction; the repo's own `CLAUDE.md` is still read by Claude Code as usual.
- **Launch:** `claude` (binary configurable) with `--model` from the tier (small → haiku, medium →
  sonnet, large → opus) and a first prompt ("read your task with get_my_task") so the session starts
  working. No permission-bypass flag: `PreToolUse` decides, and permission prompts surface through the
  `Notification` hook (§1.8).
- **Hook bridge** (`adapters-agent/src/bridge/`, built to `dist/bridge/hook-bridge.js`, exported as
  `@kdsah-hq/adapters-agent/hook-bridge`): `node hook-bridge.js <agent.json> <Hook>` reads the hook JSON
  on stdin, POSTs it to `/hooks/<agentId>/<Hook>` with the agent's token, prints the daemon's decision.
  If the daemon cannot be reached, `PreToolUse` is denied (fail closed) and other hooks pass silently.
  One transport for both CLIs (Codex hooks are command-only, P1-09).
- **Usage:** `parseUsage(path, offset)` returns `{ usage, nextOffset }` (ADR 0015): complete JSONL lines
  only, assistant messages with `message.usage`, one entry per message id. Turning `Stop` into
  `usage.recorded` events (with the cursor kept per agent) is wired in P1-15.
- **Signals:** `isAuthError` (login required, expired OAuth token, invalid API key) and `isRateLimited`
  (usage limit reached; reset time from an epoch stamp or "resets 3pm (Asia/Kolkata)", converted to an
  ISO time) over hook payloads or terminal text.

## Out of scope here

- Skills folder (§1.10 skills arrive in Phase 2); account selection and API-key helpers (P1-15 with
  the accounts API); Stop → usage events and Notification → actions (P1-15 wiring).

## Tests (contract tests with fixtures from official docs, OQ-10)

- Config files: shape, mode 600, token only in HQ's files, nothing written to the worktree.
- Bridge against a stub HTTP server: forwards payload and token, prints the decision, denies
  `PreToolUse` when the daemon is down, adds the role on `SessionStart`.
- `parseUsage`: fixture transcript (duplicate message ids, partial last line, non-assistant lines),
  resume from `nextOffset`.
- Signals: fixture texts for sign-in, expiry, invalid key, rate limits with epoch and wall-clock resets.

## Review fixes (independent review of PR #26)

- Blocking: an allowed `PreToolUse` answered `{}`, which Claude Code reads as "no decision" and then
  prompts a human for every edit — HQ now answers an explicit `allow` (ADR 0015).
- Blocking: a failing bridge process (stale node path, missing build, crash) let the tool run — the
  PreToolUse command now exits 2 on any bridge failure.
- HQ's address and the agent id moved into the hook command; only the token is read from a file, so
  an agent cannot point its guard elsewhere. `disableAllHooks: false` in HQ's settings.
- Usage: a message split across reads counted once; a line over the read window skipped; `<synthetic>`
  entries ignored. Bridge drops tool responses; hook route body limit 16 MiB.
- Signals: sign-in patterns anchored to Claude Code's own formats (no false positives from agent
  code); "hit your limit", no bare 429; DST-correct resets; zones with digits; dated weekly resets.
- Role found next to the token file, not from the session's current folder.
- Folder trust prompt on new agent folders: OQ-14 (user decision; wiring in P1-15).
