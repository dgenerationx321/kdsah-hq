# ADR 0015: Claude Code config outside the worktree; usage cursor

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-08)

## Context

§2.6 places Claude Code's generated files in the worktree: `.claude/settings.local.json` (hooks) and
`.mcp.json` (Team MCP with the agent's token). ADR 0014 established that HQ must never create or change
a file git may track, or merges and branch switches abort; many repos track `.mcp.json` and
`.claude/settings.json`. A repo's own MCP servers would also run unreviewed code with network access.

§2.2's `parseUsage(transcriptPath, sinceOffset): Usage[]` gives no offset to resume from, so a caller
cannot read "new usage since last time" without racing the CLI's writes.

## Decision

1. The Claude Code adapter writes its files to `.git/kdsah-hq/` (inside the git dir: never worktree,
   never tracked), mode 600: `claude/settings.json` (every HQ hook runs the hook bridge),
   `claude/mcp.json` (Team MCP over Streamable HTTP with the agent's token) and `agent.json` (the
   bridge's URL, agent id and token). It launches
   `claude --settings … --mcp-config … --strict-mcp-config --model <tier> "<first prompt>"`; only HQ's
   MCP server is loaded.
2. The role (`.kdsah-hq-role.md`, ADR 0014) and a resume prompt reach Claude through the `SessionStart`
   hook's `additionalContext`, added by the bridge — present after start, resume, `/clear` and
   compaction.
3. One hook bridge (`@kdsah-hq/adapters-agent/hook-bridge`) for both CLIs: stdin JSON → POST
   `/hooks/<agent>/<Hook>` with the agent's token → the decision on stdout. HQ unreachable or settings
   damaged: `PreToolUse` is denied; other hooks pass.
4. `parseUsage(transcriptPath, sinceOffset)` returns `{ usage, nextOffset }`; it reads complete lines
   only, and the caller keeps the cursor.

## Consequences

- A repo's MCP servers are not available to agents; a needed one is a future, reviewed addition.
- Hook commands run in a shell (Git Bash on Windows, as Claude Code requires); paths are POSIX-quoted.

## Spec sections changed

§2.2 (`parseUsage` return), §2.6 (Claude Code files under `.git/kdsah-hq/`).
