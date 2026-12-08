# A session held at Claude Code's trust question restarts with its trust written again (ADR 0075)

Status: Done (PR #107, merged 2026-12-08) · Branch: `fix/claude-trust-self-heal`

**Found in the user's first local run (Lite).** A newly hired developer (Pooja) waited at Claude Code's
"trust this folder?" question in its read-only terminal. Its trust entry was missing from `~/.claude.json`
while the other agents' entries were there. The likely cause: running Claude Code sessions rewrite the
file from their own copy.

**Changes:**

- `adapters-agent/claude-code/trust.ts`: `isClaudeFolderTrusted`.
- `claude-code/adapter.ts`: the `isFolderTrusted` option and `startBlocked`.
- `shared/ports.ts`: `AgentAdapter.startBlocked?`.
- `daemon/agents/real-wiring.ts`: reads the user's real config.
- `daemon/agents/supervisor.ts`: `startCheckNow` in the scheduler pass. A session still `provisioning`
  after `startCheckMs` (20 s) that is alive and blocked is restarted, which writes the config again, with
  the same prompt. At most once a minute and three times per agent.

**Tests:**

- trust: read-back (lost after a rewrite, unknown for an unreadable file, Windows keys);
- adapter: `startBlocked` only for local workspaces with known-lost trust;
- `task-flow`: a held session is restarted once and then reports in; a session held by something else is
  never restarted.

**Checks:** lint, typecheck, unit, scenario.
