# P1-09 Codex adapter

Spec: full-project.md §1.6, §1.8, §1.14, §2.2, §2.6; OQ-10 (fixtures from official docs now, recordings
at the gate run); ADR 0014, ADR 0015, ADR 0016. Codex docs read: hooks, advanced config, config
reference, MCP, CLI reference, AGENTS.md (learn.chatgpt.com / developers.openai.com, 2026-12-02).
Goal: HQ can launch a real Codex agent with HQ's hooks, its own Team MCP identity and its role, and read
its usage, sign-in errors and rate limits — without writing any file git may track or touching the
user's `~/.codex`.
Branch: `feat/p1-codex`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-10.

## Design (ADR 0016)

- **Everything on the command line (`-c key=value`, parsed as TOML):** Codex reads config only from
  `CODEX_HOME` (the user's login lives there) and trusted project `.codex/` folders. A per-agent
  `CODEX_HOME` would need a login per agent; writing into the user's `~/.codex` or the repo's `.codex/`
  is off limits (ADR 0014). So the adapter passes:
  - `mcp_servers.kdsah-hq` = a **stdio MCP proxy** (`node mcp-proxy.js <hqUrl> <token file>`): relays
    MCP between Codex (stdio) and HQ's Team MCP (Streamable HTTP) with the token from the owner-only
    file — the token is never in an environment variable or on a command line;
  - `hooks.<Event>` = the hook bridge for SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop
    and SessionEnd (Codex has no Notification hook), with `commandWindows` for cmd-style quoting;
  - `--dangerously-bypass-hook-trust` (HQ's own hooks; the clone's `.codex/` is never trusted, so the
    repo's hooks and MCP servers do not load), `--sandbox danger-full-access --ask-for-approval never`
    (HQ's guard plus Lite/sbx are the boundary, as for Claude Code, ADR 0015), `--model` only when one is
    configured for the tier, and a first prompt.
- **Role:** through the bridge's `SessionStart` `additionalContext` (ADR 0015); the repo's own
  `AGENTS.md` is read by Codex as usual and never touched. `model_instructions_file` is not used: it
  replaces Codex's built-in instructions.
- **Decisions per CLI:** the daemon answers an allowed `PreToolUse` with `{}` for Codex (its docs define
  `deny` only; approvals are off) and with an explicit `allow` for Claude Code.
- **Usage:** `transcript_path` (Codex's session rollout JSONL): `token_count` events'
  `last_token_usage` (input includes cached input; output includes reasoning), the model from the latest
  `turn_context`; a repeated event (same running total) counted once. The format is not in Codex's docs:
  fixtures follow Codex's source and are re-recorded at the real-account gate run.
- **Signals:** sign-in ("codex login", 401 / unauthorized) and usage limits ("hit your usage limit",
  "try again in 2 hours 15 minutes" / "at 3:45 PM").
- **Dependency:** none — inline TOML values are JSON-compatible strings/arrays/tables (the planned
  `smol-toml` is not needed).

## Tests

- Launch command: every override, the proxy and bridge commands, no token anywhere in the arguments.
- MCP proxy against the real daemon: an MCP client over stdio lists the Team MCP tools and calls
  `get_my_task` as the agent; a bad token is refused.
- Daemon: `{}` for an allowed Codex `PreToolUse`, `allow` for Claude Code.
- Usage and signals from fixtures (duplicate totals, partial lines, resume offset).

## Review fixes (independent review of PR #27)

- Blocking: foreign MCP tools (`mcp__<server>__*` not HQ's) refused by the guard for every CLI.
- Blocking: `transcript_path: null` accepted (Codex sends it).
- Blocking: Windows hook command without quotes + `codex-hook.cmd` shim (fail closed), tested via
  `cmd /d /s /c` with a spaced node path; `.cmd` Codex binaries refused.
- `features.hooks=true`, `required = true`, SessionEnd timeout 5 s; proxy: errors answered, session
  re-established, protocol version set, exits on stdin end; usage state across reads; narrower 429;
  TOML refuses lone surrogates / non-finite numbers / non-bare keys and escapes DEL.
- Accepted gaps documented in ADR 0016: user-level hooks run without review; `write_stdin`.
