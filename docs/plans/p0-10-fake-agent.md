# P0-10 Fake-agent adapter, script runner, session host

Spec: full-project.md §1.6 (AgentAdapter, sessions survive a daemon restart, token in the agent's own
config), §1.8 (hooks + MCP only), §1.11 (branch `<agent>/<task-id>-<slug>`, PR title `[M1-T01] …`,
commit author `Name (KDSah-HQ)` + `HQ-Task:` trailer), §2.6 (workspace files listed in
`.git/info/exclude`), §2.8 (scenario tests with a fake-agent adapter). Phase plan:
docs/plans/phase-0.md → P0-10 and §4 (fake-agent design), ADR 0001.
Goal: a scripted stand-in for a CLI agent that uses exactly the channels a real agent uses — hooks over
HTTP, Team MCP over Streamable HTTP, real git in its own clone, PRs through the provider — and resumes
correctly after any crash or daemon restart.
Branch: `feat/p0-fake-agent`
Status: In review (autonomous mode)
Stopped at / next step: implemented; PR open, review + CI, then merge. Next: P0-11 PR reconcile, merge action, recovery.

## Design

**Script** (`fake/script.ts`, zod, `version: 1`): `agent.name` plus a list of steps:
`hook` (name, optional tool payload), `mcp` (tool, args, optional `save`), `write` (path, content →
PreToolUse/PostToolUse around it), `git` (`branch` | `commit` | `push`), `open_pr` (title, body),
`usage` (model, input, output), `pause_point` (name), `wait_for` (`pr_state: merged`, timeout),
`sleep` (ms), `exit` (code), `stall` (ms). `${task.id}`, `${task.title}`, `${task.branch}` are filled
from the `get_my_task` result.

**Runner** (`fake/runner.ts`, entry `fake/bin.ts`) — runs in the agent workspace (its cwd):

- **Idempotent steps; no hidden progress file.** On restart the script runs from the top and each step
  first checks its effect: branch exists locally/remotely, file content equal, a commit with
  `HQ-Task: <id>` already on the branch, remote head equal to local, open PR for the branch, usage line
  for this step already in the transcript. Resume therefore depends only on what HQ returns and on git
  — the same information a real agent has.
- **Hooks are fire-and-forget** (a failed POST is logged and dropped), like Claude Code's.
- **MCP calls retry** with backoff up to 60 s (the daemon may be restarting), with the real MCP SDK client.
- **Pause points:** if `KDSAH_FAKE_PAUSE=<name>`, the runner writes `.fake-agent/paused-<name>` and waits
  until the harness deletes it; then writes `.fake-agent/passed-<name>` so a resumed run does not pause
  again (test control, not task progress).
- Output: JSON lines on stdout (`{step, action, detail}`), which the session host stores.

**Adapter** (`fake/adapter.ts`, `AgentAdapter` with `id: "fake"`, ADR 0001), created with
`{ hqUrl, tokenFor(agentId), scriptFor(agent), provider }`:

- `launchCommand` → `[node, <fake bin>]` (workspace = cwd).
- `writeConfig(agent, workspace)` → `.fake-agent/config.json` (agent id, hook base URL, MCP URL, the
  agent's **own token**, provider location) with mode 0600, `.fake-agent/script.json`, and adds
  `.fake-agent/` to `.git/info/exclude` (§2.6) — the token is in a git-excluded workspace file, never in
  env or argv.
- `parseUsage(transcript, offset)` → `usage` lines after `offset`.
- `isAuthError` / `isRateLimited` → scripted markers (for Phase 2 scenarios).

**Session host** (`fake/session-host.ts`, `SessionHost`): starts the launch command **detached** with
stdout/stderr to `.fake-agent/output.log`, records the pid in `.fake-agent/pid`; `isAlive` reads the pid
file and checks the process, so it works after a daemon restart (like tmux, §1.6); `write` appends to
`.fake-agent/nudges` (the fixed wake nudge only); `onOutput` follows the log; `kill` ends the process.

**Workspace** (`daemon/src/workspace/plain.ts`): `provisionWorkspace({ home, projectId, agent, remote,
adapter })` clones the remote into `projects/<id>/agents/<agent>/` if missing (otherwise keeps it, so a
restart keeps the branch), then calls `adapter.writeConfig` (regenerated on every start, §2.6). Lite/sbx
replace this in Phase 1.

All fake pieces are exported only from `@kdsah-hq/adapters-agent/testing`.

## Tests

- script schema: valid script; unknown step, bad template, negative timeouts rejected
- runner against a real daemon (harness) + local bare remote:
  - full script reaches: task in progress, branch pushed with author/trailer, PR open with `[M1-T01]`
    title, handoff recorded, usage line written, hooks recorded as agent states/tool use
  - running the same script twice gives the same git and PR state (idempotent)
  - daemon down: hooks dropped, MCP calls retry and succeed once it is back
  - pause point waits for the harness and is not repeated after a restart
- adapter: config file mode 0600 (POSIX), token only in the excluded file, `.git/info/exclude` lists it,
  `parseUsage` from an offset
- session host: start, isAlive true → kill → false, isAlive after a "restart" (new host instance)

## Dependencies

None new (`adapters-agent` adds workspace deps on `shared`, `adapters-git` and the MCP SDK already pinned).

## Implementation notes

- Integration tests live in `packages/daemon` (they need a running daemon); `adapters-agent` cannot
  depend on `daemon` (the dependency goes the other way), so its own tests cover the schema and adapter.
- Templates are filled in MCP argument strings too (`write_handoff`'s `taskId: "${task.id}"`).
- The agent process is the compiled `dist/fake/bin.js` (exported as `@kdsah-hq/adapters-agent/fake-bin`);
  Node 22 cannot run the TypeScript source, and CI builds `dist` in its typecheck step.
- `write_handoff` is not idempotent by nature (a resumed agent may write its handoff again); the latest
  `handoff.written` wins. Git and PR effects are idempotent, which is what the gate checks.

## Results

16 new tests (adapters-agent 11, daemon integration 5: full task to an open PR, idempotent rerun, daemon
outage with dropped hooks and retried MCP, pause point, detached process across a new host instance);
544 in total.

## Independent review (PR #12) — all 10 findings fixed

1. **Agents inherited the daemon's whole environment** (any secret in it) → the session host passes an
   allowlist (PATH, home/temp folders, Windows system paths, locale) plus what the caller gives; a test
   checks a secret in the daemon's env never reaches the agent process.
2. A resumed agent could open a second PR after a merge → any PR for the branch (open/merged/closed)
   means `open_pr` is done, and merged work is never pushed again.
3. A failed spawn emitted an unhandled `error` event that could crash the daemon → `start` resolves on
   `spawn` and rejects on `error` with an `HqError`.
4. `parseUsage` threw on a partial last line → only complete lines are read; bad lines are skipped.
5. The commit step failed after a merge (it looked only at `origin/main..HEAD`) → it looks for the
   `HQ-Task:` trailer in the branch's history, merged or not.
6. `start` could run two sessions in one workspace, and a pid reused after a reboot looked alive → a
   running agent is refused (`CONFLICT`), and the pid file records the start time; a pid from before
   the last boot is never treated as alive.
7. MCP retried every error for 60 s → only "HQ unreachable" errors are retried; 4xx, protocol errors
   and refused tools fail at once (a bad token fails in under a second; test included).
8. A missing `dist` gave MODULE_NOT_FOUND → `HqError` with "Run: pnpm build".
9. Output decoding broke multibyte characters split across polls and stopped after a log was recreated
   → `StringDecoder` and an offset reset.
10. Plain `Error`s → `HqError` (including the runner's `ScriptError`).

Results: 25 fake-agent tests (adapters-agent 18, daemon integration 7), 553 in total.
