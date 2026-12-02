# ADR 0016: Codex via command-line overrides and a stdio Team MCP proxy

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-09)

## Context

§2.6 places Codex's config in the worktree (`.codex/config.toml`, mode 600, with project trust so
project hooks load). ADR 0014 forbids writing files git may track, and repos do track `.codex/`.
Codex reads config files only from `CODEX_HOME` (where the user's login lives) and from trusted project
`.codex/` folders; a per-agent `CODEX_HOME` would need a separate login per agent, and writing into the
user's `~/.codex` touches the user's own setup. Codex's MCP HTTP entries take a token from an environment
variable or a header — the agent's token would sit in the agent's environment, which the session-env
policy refuses.

## Decision

1. The Codex adapter passes everything as `-c key=value` overrides (values are inline TOML):
   - `mcp_servers.kdsah-hq` = `node mcp-proxy.js <hqUrl> <token file>` — a stdio MCP server that relays
     every message to HQ's Team MCP over Streamable HTTP with the token from the owner-only
     `.git/kdsah-hq/agent.json`. The token is never in an environment variable or on a command line;
     identity still comes from the token (§1.6).
   - `hooks.<Event>` for SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop and SessionEnd,
     each running the hook bridge (ADR 0015), with `commandWindows` for cmd-style quoting; PreToolUse
     fails closed (exit 2) if the bridge process itself fails.
2. Flags: `--dangerously-bypass-hook-trust` (HQ's own hooks; the clone's `.codex/` is never trusted, so
   a repo's hooks and MCP servers do not load), `--sandbox danger-full-access --ask-for-approval never`
   (HQ's guard plus the Lite/sbx modes are the boundary, as for Claude Code), `--model` only when one is
   configured for the tier (Codex model names change often), and a first prompt.
3. The role reaches Codex through the bridge's SessionStart `additionalContext`; the repo's `AGENTS.md`
   is untouched. `model_instructions_file` is not used (it replaces Codex's built-in instructions).
4. The daemon answers an allowed PreToolUse with `{}` for Codex (its docs define only `deny`) and with an
   explicit `allow` for Claude Code (ADR 0015).
5. Usage comes from the session rollout at `transcript_path`: `token_count` events' `last_token_usage`
   (cached input split out as cache reads), the model from the latest `turn_context`, a repeated running
   total counted once. Codex's docs do not describe this format; fixtures follow its source and are
   re-recorded at the real-account gate run (OQ-10).

6. **Review fixes (PR #27):**
   - The guard refuses MCP tools of any server but HQ's (`mcp__<server>__*`) for every CLI: Codex has no
     `--strict-mcp-config`, and a user's own MCP servers (their GitHub token, a filesystem server) would
     bypass the path guard and the Team MCP ACL.
   - `-c features.hooks=true` (a user's `hooks = false` cannot switch HQ's off); the Team MCP entry is
     `required = true`; the hook payload's `transcript_path` may be null.
   - **Windows:** cmd strips or mangles quotes in a hook command line, so `commandWindows` has none —
     `.git\kdsah-hq\codex-hook.cmd <url> <agent> .git\kdsah-hq\agent.json <Hook>` (relative to the
     session folder); the shim holds the quoted node and bridge paths and turns a failing bridge into exit
     2 for PreToolUse. Tested through `cmd /d /s /c` with a node path containing a space. A `.cmd`/`.bat`
     Codex binary is refused (cmd would re-parse the overrides): HQ starts `codex.exe`.
   - The proxy answers a failed request with a JSON-RPC error instead of exiting, re-establishes a lost
     session by replaying the client's handshake, sets the negotiated protocol version, and ends its
     session and exits when the CLI goes away.
   - Usage keeps the model and the running total across reads (recovered from the lines before the
     offset).

## Consequences

- No dependency is needed to write TOML (inline values only); `smol-toml` from the phase plan is dropped.
- The user's own `~/.codex/config.toml` still applies (as Claude Code's user settings do, ADR 0015), and
  `--dangerously-bypass-hook-trust` also runs the user's own user-level hooks without a review prompt.
- Codex's `write_stdin` does not re-run PreToolUse (Codex docs): input written to an already running
  program is not checked. Interactive interpreters are refused at start (ADR 0009); this gap is accepted
  for Lite (trusted work) and closed by sbx.
- Real Codex behaviour (override parsing of hook arrays, hook trust bypass, Windows hook shell) is
  confirmed at the gate run; contract tests pin the shapes from the docs.

## Spec sections changed

§2.6 (Codex: no `.codex/config.toml` in the workspace; overrides and the MCP proxy instead).
