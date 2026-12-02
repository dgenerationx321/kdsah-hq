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
   agent's token for the bridge). It launches
   `claude --settings … --mcp-config … --strict-mcp-config --model <tier> "<first prompt>"`; only HQ's
   MCP server is loaded.
2. The role (`.kdsah-hq-role.md`, ADR 0014) and a resume prompt reach Claude through the `SessionStart`
   hook's `additionalContext`, added by the bridge — present after start, resume, `/clear` and
   compaction.
3. One hook bridge (`@kdsah-hq/adapters-agent/hook-bridge`) for both CLIs:
   `node hook-bridge.js <hqUrl> <agentId> <token file> <Hook>` — stdin JSON → POST
   `/hooks/<agent>/<Hook>` with the agent's token → the decision on stdout. HQ's address and the
   agent id are arguments in the CLI's settings (read once at startup), so an agent cannot redirect its
   own guard by editing a file; only the token is read from `.git/kdsah-hq/agent.json`. HQ unreachable,
   refusing or answering nonsense: `PreToolUse` is denied; other hooks pass. If the bridge process
   itself fails, the PreToolUse command exits 2 (block): the CLIs treat any other failure as
   non-blocking. Tool responses are dropped before sending; the hook route accepts 16 MiB.
4. **Allowed tool calls get an explicit `allow`** (`permissionDecision: "allow"`). An empty answer
   means "no decision" to Claude Code, which would then ask a human for every edit: HQ's guard is the
   one decider (§1.2). HQ's settings set `disableAllHooks: false`, so a repo's own Claude settings
   cannot switch HQ's hooks off.
5. `parseUsage(transcriptPath, sinceOffset)` returns `{ usage, nextOffset }`; it reads complete lines
   only, holds back a message that is not finished (the cursor stays at its first line, so a message
   split across two reads is counted once), and skips a single line larger than the read window.

## Consequences

- A repo's MCP servers are not available to agents; a needed one is a future, reviewed addition.
- The user's own `~/.claude/settings.json` (hooks, plugins) still applies to agents in Lite mode, as
  Claude Code merges it; sbx agents have their own home. HQ's guard decides every tool call either way.
- Claude Code's folder-trust prompt on a new agent folder is open (OQ-14).
- Hook commands run in a shell (Git Bash on Windows, as Claude Code requires); paths are POSIX-quoted.

## Spec sections changed

§2.2 (`parseUsage` return), §2.6 (Claude Code files under `.git/kdsah-hq/`).
