---
"@kdsah-hq/adapters-agent": minor
"@kdsah-hq/shared": minor
---

Claude Code adapter (ADR 0015): hooks, Team MCP and bridge settings under `.git/kdsah-hq/` passed with
`--settings`/`--mcp-config --strict-mcp-config`; a hook bridge for both CLIs (fails closed for
`PreToolUse`; adds the role on `SessionStart`); transcript usage with a resume offset; sign-in and
rate-limit detection with reset times.
