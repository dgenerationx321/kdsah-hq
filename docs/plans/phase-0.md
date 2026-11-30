# Phase 0 — Foundations (phase plan)

Spec: full-project.md §1.1, §1.2, §1.3, §1.4, §1.5, §1.17, §1.20, §1.21 (Phase 0), §2.2, §2.3, §2.6, §2.8.
Also consulted for the gate slice: §1.6 (AgentAdapter), §1.8 (hooks, MCP tools), §1.10 (role file schema),
§1.11 (GitProvider, branch/PR rules), §2.1 (state machines), §2.4 (MCP schemas), §2.5 (recovery).

Status: Gate scenarios S1–S4 green in CI on all four OS jobs (P0-12, PR #14); awaiting the user's sign-off (CLAUDE.md "Current phase" is changed by the user)
Stopped at / next step: all 12 tasks merged or in review; the user decides whether the Phase 0 gate has passed.

---

## 1. Goal and gate

Build the foundations — monorepo, shared schemas, event store, daemon, CLI and a fake agent — and prove them
with one scenario test:

> A fake agent takes a scripted task to a **merged PR on a local bare git remote**, and a **daemon restart in
> the middle resumes correctly**.

"Resumes correctly" is defined here so it can be tested (see P0-12):

1. The task ends `done`, the PR ends `merged`, the default branch on the bare remote has the agent's commit.
2. No duplicate facts: exactly one `pr.opened` and one `pr.merged` for the PR, one `task.assigned`.
3. Projections rebuilt from snapshot + tail equal projections rebuilt by replaying every event from id 1.
4. Every task/agent transition in the log is legal under §2.1.

## 2. The gap between the checklist and the gate

The six checklist items alone cannot reach the gate. A merged PR after a restart also needs a thin slice of
work that the roadmap places in Phase 1 and 2: agent tokens, a hook receiver, a few Team MCP tools, a PR
poller, a merge action and startup recovery. This plan builds **thin, spec-shaped slices** of those, behind
the HLD seams, so Phase 1 and 2 extend them instead of replacing them. What is _not_ built in Phase 0:

| Not in Phase 0                                  | Phase 0 stand-in                                                                    |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| Scheduler (§2.5)                                | The scenario seeds `agent.hired`, `task.created`, `task.assigned` events            |
| Lead planning tools, team proposal              | Seeded events (above)                                                               |
| `PreToolUse` enforcement (file scope, locks, …) | Hook route exists, validates payload, records the event, always answers "allow"     |
| Full ACL and all MCP tools                      | ACL table with only the Phase 0 tools; test asserts every registered tool has a row |
| Checks runner and gate agents                   | Pass-through `GateRunner`: no checks configured, no gates required (OQ-2)           |
| Real sandboxes (sbx, Lite) and tmux / node-pty  | Plain clone workspace + `ChildProcessSessionHost` (fake agents only)                |
| GitHub / GitLab providers                       | `LocalBareGitProvider` test double (OQ-3)                                           |
| Watchdog, rate limits, cost                     | Not built                                                                           |
| UI                                              | None; the CLI and tests use the API                                                 |

This is OQ-1; the plan assumes the default (build thin slices).

## 3. Task list (one PR each, in order)

| #     | Branch                       | Title                                               | Depends on |
| ----- | ---------------------------- | --------------------------------------------------- | ---------- |
| P0-01 | `feat/p0-monorepo`           | Monorepo, TypeScript strict, Vitest, lint, CI       | —          |
| P0-02 | `feat/p0-shared-schemas`     | `shared`: errors, events, config, role, interfaces  | 01         |
| P0-03 | `feat/p0-event-store`        | `core` event store + SQLite storage adapter         | 02         |
| P0-04 | `feat/p0-projections`        | Projections, state machines, snapshot + replay      | 03         |
| P0-05 | `feat/p0-daemon-lifecycle`   | Daemon lifecycle, `daemon.json`, logging, global.db | 03         |
| P0-06 | `feat/p0-daemon-api`         | Project registry, HTTP + WS API, tokens             | 04, 05     |
| P0-07 | `feat/p0-cli`                | CLI commands and OS setup checks                    | 06         |
| P0-08 | `feat/p0-local-git`          | Git runner + `LocalBareGitProvider` test double     | 02         |
| P0-09 | `feat/p0-agent-plumbing`     | Agent tokens, hook receiver, thin Team MCP          | 06         |
| P0-10 | `feat/p0-fake-agent`         | Fake-agent adapter, script runner, session host     | 08, 09     |
| P0-11 | `feat/p0-task-flow-recovery` | PR reconcile, merge action, startup recovery        | 04, 08, 10 |
| P0-12 | `feat/p0-gate-scenario`      | Gate scenario tests, docs, phase close              | 07, 11     |

P0-08 can run in parallel with P0-03…P0-07. Each task still gets its own `docs/plans/p0-NN-<slug>.md`
(template §3.2) at its start, which refines files and tests and waits for your OK.

Every task's acceptance includes: `pnpm lint && pnpm typecheck && pnpm test` green locally and in CI on all
matrix OSes (plus `pnpm test:scenario` from P0-10 on), Definition of Done §3.4 ticked in the PR.

---

### P0-01 Monorepo, TypeScript strict, Vitest, lint, CI

**Files**

- `package.json` (root, private, `packageManager` pinned, `engines.node >=22`), `pnpm-workspace.yaml`,
  `.npmrc`, `.nvmrc`, `.gitignore` (incl. `reference/`), `.editorconfig`
- `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, ESM `NodeNext`),
  project references per package
- `eslint.config.js` (flat config, typescript-eslint strict-type-checked, `no-explicit-any` error,
  `import/no-default-export`), Prettier config
- `vitest.workspace.ts` with two projects: `unit` (default) and `scenario` (`tests/scenario/**`)
- `packages/{shared,core,daemon,adapters-agent,adapters-git,cli}/` each with `package.json`, `tsconfig.json`,
  `src/index.ts`, one smoke test. Other packages from §1.20 are created in the phase that needs them.
- Architecture guard: an ESLint `no-restricted-imports` rule for `packages/core` banning `node:fs`,
  `node:net`, `node:http`, `node:child_process`, `node:timers`, `better-sqlite3`, etc.
- `.github/workflows/ci.yml`: matrix `macos-latest`, `ubuntu-latest`, `windows-latest`, and **bare Linux**
  (OQ-8); steps install → lint → typecheck → test → test:scenario → build
- `.changeset/config.json`, `LICENSE` (Apache-2.0, per §1.2), `THIRD_PARTY_NOTICES.md` (empty header)

**Scripts:** `dev`, `build`, `lint`, `typecheck`, `test`, `test:scenario` as in CLAUDE.md.

**Tests:** smoke test per package; a lint fixture test proving `core` importing `node:fs` fails lint.

**Acceptance:** fresh clone → `pnpm install && pnpm lint && pnpm typecheck && pnpm test` green on all four CI
jobs; `pnpm test:scenario` runs (zero tests is OK here).

**Dependencies (dev):** typescript (Apache-2.0), vitest (MIT), eslint + typescript-eslint (MIT),
eslint-plugin-import-x (MIT), prettier (MIT), @changesets/cli (MIT). All pinned exactly; licences re-checked
at install.

---

### P0-02 `shared`: errors, events, config, role files, interfaces

**Files** (`packages/shared/src/`)

- `errors.ts` — `HqError { code, message, fix? }`, `HqErrorCode` string union, `isHqError()`
- `ids.ts` — branded types and zod: `ProjectId` (`<slug>-<6 hex>`), `AgentId`, `TaskId` (`/^M\d+-T\d+$/`),
  `MilestoneId`, `Actor` (`user | hq | <agent-id>`), `RelPath` (§2.4)
- `events.ts` — zod discriminated union `HqEventSchema` with **one member per event type in §1.5** (30), plus
  `StoredEvent` (`id, at, actor, agentId?, taskId?, type, payload`). Only three payloads are given in §2.2;
  the P0-02 task plan lists every payload shape for your approval before code (OQ-6)
- `states.ts` — `TaskStatus`, `AgentStatus` enums from §2.1
- `config/project-json.ts` — §2.6 `project.json` v1 (+ `migrate()` scaffold keyed on `version`)
- `config/team-yaml.ts`, `config/network-yaml.ts` — v1 schemas (network fields from §1.7)
- `config/daemon-json.ts` — `{ version, pid, port, startedAt, localToken }` per §1.4
- `config/role.ts` — role file schema from §1.10
- `ports.ts` — interfaces from §2.2 verbatim (`EventStore`, `Projection<S>`, `Scheduler`, `GateRunner`,
  `Watchdog`, `SandboxAdapter`, `SessionHost`, `Notifier`, `SecretStore`), `AgentAdapter` (§1.6),
  `GitProvider` (§1.11), plus purity ports for `core`: `Clock`, `IdGen`, `Random`, `Logger`
- `api.ts` — zod for HTTP bodies and WS messages in §2.3 that Phase 0 uses

**Tests:** every event type has a schema (test enumerates the §1.5 list); round-trip parse of a valid sample
per event; rejections for bad ids, absolute/`..` paths, unknown event type; `project.json` example from §2.6
parses; role example from §1.10 parses; `migrate()` rejects unknown future versions with `HqError`.

**Acceptance:** `shared` has no runtime deps except zod (+ `yaml` for parsing helpers); no I/O.

**Dependencies:** zod (MIT), yaml (ISC).

---

### P0-03 `core` event store + SQLite storage adapter

**Files**

- `packages/core/src/events/event-store.ts` — `createEventStore(storage: EventStorage, clock: Clock): EventStore`.
  Validates each event with zod before append; `append` is sync, one transaction; `appendMany` atomic;
  `since(id, filter)`; `subscribe` fires after commit, in id order
- `packages/shared/src/ports.ts` — add `EventStorage` port (`insertEvents(rows): StoredEvent[]` in one tx,
  `readSince`, `getSnapshot`, `putSnapshot`, `transaction(fn)`) — this is the "storage adapter" seam
- `packages/core/src/testing/memory-storage.ts` — in-memory `EventStorage` for unit tests
- `packages/daemon/src/storage/sqlite/` — better-sqlite3 + Drizzle implementation: `open(path)` with
  `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, prepared statements; Drizzle schema for the
  §1.5 `project.db` tables + `snapshots` + `schema_version` (OQ-4); migration runner
  (OQ-5 covers where this code lives)

**Interfaces:** `EventStore` exactly as §2.2.

**Tests**

- core (memory storage): append/since ordering, `appendMany` atomic (one invalid event → none written),
  filter by type/task, subscribe/unsubscribe, subscriber error does not break append
- daemon (real SQLite in a temp dir): same contract suite run against the SQLite adapter (shared test
  factory), rollback on throw inside transaction, WAL mode on, reopen keeps data, 10k events append + full
  read under a budget (number set in the task plan)

**Risks:** better-sqlite3 prebuilds on Windows / bare Linux → CI covers both; fallback is `node:sqlite`
behind the same port (ADR if needed).

**Dependencies:** better-sqlite3 (MIT), drizzle-orm (Apache-2.0), drizzle-kit (licence checked at install;
dev only).

---

### P0-04 Projections, state machines, snapshot + replay

**Files** (`packages/core/src/projections/`)

- `tasks.ts`, `agents.ts`, `pull-requests.ts` — pure `Projection<S>`; enforce §2.1 transitions: an illegal
  transition throws `HqError('ILLEGAL_TRANSITION')` at append time (core checks the projection before the
  event is committed)
- `machines.ts` — task and agent transition tables (incl. Blocked/Cancelled, "agent lost → todo")
- `engine.ts` — `ProjectionEngine`: holds states, applies events, snapshots each projection every
  `snapshotEvery` events through `EventStorage.putSnapshot`, `rebuild()` = latest snapshot + `since()`
- `replay.ts` — `replayFromZero()` used by tests and a future `doctor --verify`
- `packages/daemon/src/storage/sqlite/materialize.ts` — writes projection rows to the §1.5 `tasks`,
  `agents`, `pull_requests` tables in the same transaction as the event (tables stay a projection)

**Tests:** every legal transition passes and every illegal one throws (table-driven); snapshot + tail ==
replay from zero (property test over generated legal event sequences, fast-check); snapshot written at
the configured interval; corrupt/unknown snapshot version → full replay, logged.

**Dependencies:** fast-check (MIT, dev).

---

### P0-05 Daemon lifecycle, `daemon.json`, logging, global.db

**Files** (`packages/daemon/src/`)

- `lifecycle/start.ts` — bind `127.0.0.1:<port>` (default 7420, `--port`), write `~/.kdsah-hq/daemon.json`
  (mode 600 where supported) after listen succeeds, remove it on clean shutdown
- `lifecycle/discover.ts` — read `daemon.json`; stale if pid dead or the authenticated ping
  (`GET /api/projects` with `localToken`) fails → clean up; used by the CLI
- `lifecycle/shutdown.ts` — SIGINT/SIGTERM: stop accepting, flush WS, snapshot projections, close DBs
- `lifecycle/version.ts` — CLI newer than daemon → `HqError('DAEMON_OUTDATED', fix: 'kdsah-hq stop')`;
  the full "agents stop at a checkpoint" flow arrives with real agents (Phase 1/2)
- `home.ts` — `~/.kdsah-hq` layout from §1.4 (`KDSAH_HQ_HOME` override for tests)
- `storage/global/` — global.db schema from §1.5 + migrations
- `log.ts` — pino to `~/.kdsah-hq/logs/daemon-*.log` and `projects/<id>/logs/`, daily rotation, redaction
  paths for tokens, `authorization`, `cookie`, any value registered by SecretStore
- `main.ts` — composition root: wires storage, clock, logger, adapters

**Tests:** second start on the same home finds the first daemon instead of binding; stale `daemon.json`
(dead pid) is replaced; port in use by something else → `HqError('PORT_IN_USE', fix: '--port 8420')`;
server never listens on `0.0.0.0` (assert address); log redaction test: a token and an `Authorization`
header never reach the log output; global.db migrations idempotent.

**Dependencies:** pino (MIT), pino-roll or equivalent (licence checked; else own rotation).

---

### P0-06 Project registry, HTTP + WS API, tokens

**Files** (`packages/daemon/src/`)

- `http/server.ts` — Fastify; auth hook: browser routes need the per-start **browser token**, CLI uses the
  **local token** from `daemon.json`; both rotate every start; constant-time compare
- `http/routes/projects.ts` — `GET /api/projects`, `POST /api/projects` (register folder: read `origin`,
  mint id `<slug>-<6 hex>`, write `<repo>/.kdsah-hq/project.json`; existing file → reuse id; same remote
  already registered under another folder → `409` with `{ options: ['open-existing','create-new'] }`),
  `POST /api/projects/:id/pause|resume`
- `http/routes/snapshot.ts` — `GET /api/projects/:id/snapshot`
- `http/routes/setup.ts` — `GET /api/setup/checks` (checks module from P0-07 lives in daemon so CLI and UI
  share it)
- `ws/hub.ts` — `/ws?project=:id`: origin check on upgrade, token check, events batched every ~50 ms,
  `resume-from` replays from the event store
- `projects/registry.ts` — global.db `projects` rows, open/close one `ProjectRuntime` (event store +
  projection engine) per project, lazily
- All HTTP bodies validated with zod from `shared/api.ts`; errors map `HqError` → JSON `{code,message,fix}`

**Interfaces:** routes and WS messages exactly as §2.3 (only those listed above in Phase 0).

**Tests** (Fastify `inject` + a real ws client): 401 without token / wrong token / other origin; register →
`project.json` written and committed-ready, `project.created` event; re-register same folder → same id;
two folders with the same name → different ids; duplicate remote → 409 with options; pause/resume
(OQ-7); WS receives batched deltas; `resume-from` after reconnect returns exactly the missed events.

**Dependencies:** fastify (MIT), @fastify/websocket (MIT) / ws (MIT).

---

### P0-07 CLI commands and OS setup checks

**Files**

- `packages/cli/src/bin.ts` — `kdsah-hq` bin (`node:util parseArgs`, no CLI framework)
- `packages/cli/src/commands/{open,list,pause,resume,stop,doctor}.ts` — `open` (default): discover or start
  the daemon (detached), register/open the cwd project, handle the 409 prompt (`node:readline`), print the
  URL (browser opening is wired but harmless until the UI exists); `--port`
- `packages/daemon/src/setup/checks.ts` — machine check (OS, RAM, CPU → suggested max agents, OQ-9),
  Node ≥ 22, git, `gh` or `glab`, tmux (macOS/Linux only), sbx (optional); each result
  `{ id, ok, version?, explain, fix }` with the OS-specific commands from §1.17. Process execution goes
  through an injected `Exec` port so checks are unit-testable
- `packages/cli/src/output.ts` — plain text, `HqError` → message + fix, exit codes

**Tests:** arg parsing per command; `open` starts a daemon when none, reuses it when present (real
processes, temp `KDSAH_HQ_HOME`, random port); `stop` removes `daemon.json`; checks with a fake `Exec` per
OS return the right fix commands; tmux check absent on Windows.

**Acceptance:** `pnpm --filter cli build && node packages/cli/dist/bin.js doctor` prints checks on each CI OS;
on bare Linux it reports `gh`/tmux missing with fixes and exits non-zero.

---

### P0-08 Git runner + `LocalBareGitProvider` test double

**Files** (`packages/adapters-git/src/`)

- `git/run.ts` — `execFile('git', args)` wrapper, no shell, typed errors (`HqError('GIT_FAILED')`), env
  scrubbed (no credential helpers inherited in tests)
- `local/local-bare-provider.ts` — implements `GitProvider` over a local bare repo (OQ-3):
  PRs stored in `<bare>.git/kdsah-prs.json` (number, branch, title, body, state, headSha, timestamps);
  `createPullRequest` requires the branch to exist on the remote; `listPullRequests(since)`;
  `getChecks` → `{ state: 'none' }`; `merge(n)` merges the branch into the default branch through a temp
  clone with a merge commit and pushes; `revert(n)` creates a revert branch + PR; `checkAccess` reports
  `protected: true`
- Exported only from the `@kdsah-hq/adapters-git/testing` subpath so it is never wired in production
- `packages/adapters-git/src/testing/fixtures.ts` — `createBareRemote({ defaultBranch })` with a seeded
  initial commit (README)

**Tests:** create PR for unpushed branch fails; list after create; merge puts the commit on the default
branch of the bare repo; merging twice → `HqError('PR_NOT_OPEN')`; PR title `[M1-T01] …` round-trips;
works with paths containing spaces (Windows).

---

### P0-09 Agent tokens, hook receiver, thin Team MCP

**Files** (`packages/daemon/src/`)

- `agents/tokens.ts` — mint 32-byte random token, store SHA-256 hash in the `agents` projection
  (`token_hash`), `resolveAgent(token)` → agent or null; rotates on agent (re)start; stopped agent or other
  project → reject
- `hooks/route.ts` — `POST /hooks/:agentId/:event`; identity from `Authorization: Bearer <agent token>`
  only; the `:agentId` path segment must equal the token's agent or 403 (it is never trusted alone);
  zod schemas for `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Notification`, `Stop`,
  `SessionEnd` payloads (shapes modelled on Claude Code hook input: `session_id`, `transcript_path`, `cwd`,
  `hook_event_name`, `tool_name`, `tool_input`); maps to `agent.state` / `tool.used` events per §1.8;
  `PreToolUse` answers allow (enforcement is Phase 1)
- `mcp/server.ts` — `POST /mcp` Streamable HTTP with the MCP TypeScript SDK; per-request agent from token
- `mcp/tools/{get-my-task,set-my-status,write-handoff,check-inbox}.ts` — zod inputs from §2.4; first
  `get_my_task` by the assignee moves the task `assigned → in_progress`; `write_handoff` emits
  `handoff.written`
- `mcp/acl.ts` — `tool → allowed roles` table (§2.4) with the four Phase 0 tools

**Tests:** wrong/missing token → 401; token of agent A on `/hooks/B/...` → 403; stopped agent's token → 401;
invalid hook payload → 400 with a plain message; every registered MCP tool has an ACL row; a role not in
the row is rejected with the reason; `get_my_task` for an unassigned agent returns a clear "no task" result;
tokens never appear in logs or event payloads.

**Dependencies:** @modelcontextprotocol/sdk (MIT).

---

### P0-10 Fake-agent adapter, script runner, session host

See §4 for the design. **Files**

- `packages/adapters-agent/src/fake/adapter.ts` — `AgentAdapter` with `id: 'fake'` (OQ-3)
- `packages/adapters-agent/src/fake/script-schema.ts` — zod schema for fake scripts
- `packages/adapters-agent/src/fake/runner.ts` + `bin.ts` — the fake agent process
- `packages/adapters-agent/src/fake/session-host.ts` — `ChildProcessSessionHost` implementing `SessionHost`
- `packages/daemon/src/workspace/plain.ts` — provisions `projects/<id>/agents/<agent>/` as a clone of the
  remote and calls `adapter.writeConfig`; adds generated files to `.git/info/exclude` (§2.6). Lite/sbx
  replace this in Phase 1
- `tests/scenario/scripts/*.yaml` — example scripts; `tests/scenario/harness.ts` (temp home, bare remote,
  daemon in-process or as a child process, event-log assertions)

**Tests:** script schema accepts/rejects; runner unit tests against a stub HQ (each step type); steps are
idempotent (run twice → same git and PR state); hooks are fire-and-forget (daemon down → dropped, run
continues), MCP calls retry with backoff; `parseUsage` reads the fake transcript; first scenario test:
happy path in-process (no restart) reaches `ready_to_merge`.

---

### P0-11 PR reconcile, merge action, startup recovery

Pure decisions in `core`, execution in `daemon` (§2.5: pure functions return actions).

**Files**

- `packages/core/src/flow/reconcile-prs.ts` — `reconcilePrs(projections, providerPrs) → HqEvent[]`: links PR
  to task by `[M1-T01]` in the title, emits `pr.opened` / `pr.merged` only if not already recorded
  (idempotent), moves task `in_progress → checks`
- `packages/core/src/flow/gate-flow.ts` — on `checks`: ask `GateRunner`; Phase 0 pass-through runner →
  `checks → gates → ready_to_merge` and `action.created(kind:'merge')` (OQ-2)
- `packages/core/src/recovery/plan.ts` — `planRecovery(projections, alive: Map<AgentId,boolean>) → Action[]`
  following §2.5: restart lost sessions with a resume prompt (task, last handoff, branch, open findings);
  agent with no restart possible → task back to `todo`, branch kept
- `packages/daemon/src/flow/pr-poller.ts` — polls `provider.listPullRequests` on an interval from settings
  (fast in tests), feeds `reconcilePrs`
- `packages/daemon/src/http/routes/actions.ts` — `POST /api/projects/:id/actions/:actionId`
  (approve | deny) → for `merge`: `provider.merge(n)` then reconcile → `pr.merged`, task `done`,
  `action.resolved`
- `packages/daemon/src/recovery/run.ts` — on daemon start: `engine.rebuild()`, check `sessionHost.isAlive`,
  run `planRecovery`, execute, run one PR reconcile before accepting work

**Tests (unit, core):** reconcile is idempotent (same provider list twice → no new events); PR merged on the
provider while the daemon was down → `pr.merged` on next reconcile; recovery plan for each agent status;
agent token rotated on restart. **Tests (daemon):** approve merge action → bare remote default branch has
the commit; deny → task back to `in_progress` with an `action.resolved` event.

---

### P0-12 Gate scenario tests, docs, phase close

**Files:** `tests/scenario/gate-merged-pr.test.ts`, `tests/scenario/gate-restart.test.ts`,
`tests/scenario/scripts/{happy-path,resume}.yaml`, README "Development" section, spec updates for anything
added (via the ADRs), this plan marked Done, CLAUDE.md "Current phase" left for you to change.

**Scenarios** (daemon runs as a **real child process** started through the CLI entry, temp home, random
port; fake agent is a separate detached process):

| Scenario                              | Restart point                     | What must happen                                                                                                                                                                           |
| ------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S1 happy path                         | none                              | task `done`, PR `merged`, commit on bare `main`, invariants 1–4                                                                                                                            |
| S2 daemon killed, agent survives      | after branch push, before PR      | agent's hooks during the gap are dropped, MCP calls retry; daemon restarts, recovery sees agent alive, PR poller finds the PR → invariants 1–4                                             |
| S3 daemon + agent killed              | after PR opened, before handoff   | recovery finds agent not alive, rotates its token, restarts it with the resume prompt; script resumes idempotently (sees pushed branch + open PR), writes handoff → merge → invariants 1–4 |
| S4 daemon killed after provider merge | between `merge()` and `pr.merged` | reconcile on start emits exactly one `pr.merged`; task `done`                                                                                                                              |

Kill = hard kill (`SIGKILL` / `TerminateProcess`), not graceful shutdown. All four run on every CI OS.

**Acceptance (= Phase 0 gate):** S1–S4 green in CI on macOS, Ubuntu, Windows and bare Linux.

---

## 4. Fake-agent adapter design

**Purpose.** Stand in for a real CLI agent in scenario tests: speak the same channels a real agent uses
(hooks over HTTP, Team MCP over Streamable HTTP, real `git` in its own clone, PR creation through the
provider), driven by a script instead of a model. It never touches the network beyond 127.0.0.1.

**Adapter** (`AgentAdapter`, `id: 'fake'`)

- `launchCommand(agent)` → `[process.execPath, <fake bin>, '--workspace', <dir>]`
- `writeConfig(agent, workspace)` → writes `.fake-agent/config.json` (MCP URL + this agent's token, hook
  base URL `http://127.0.0.1:<port>/hooks/<agentId>/`), `.fake-agent/script.yaml` (copied from the
  scenario), `.fake-agent/prompt.md` (task or resume prompt), and lists them in `.git/info/exclude` —
  the same shape as Claude Code's `.mcp.json` + `.claude/settings.local.json`. The token is in a
  git-excluded workspace file, never in the process env or argv
- `parseUsage(transcriptPath, offset)` → reads `.fake-agent/transcript.jsonl` lines `{type:'usage',…}`
- `isAuthError` / `isRateLimited` → match scripted marker strings (used by Phase 2 scenarios)

**Script format** (YAML, zod-validated, `version: 1`)

```yaml
version: 1
agent: { name: Meera } # used for commit author "Meera (KDSah-HQ)"
steps:
  - hook: SessionStart
  - mcp: get_my_task # result stored as ${task}
    save: task
  - hook: UserPromptSubmit
  - mcp: set_my_status
    args: { text: "Adding greeting" }
  - git: branch # <agent>/<task-id>-<slug> from ${task}
  - write: { path: "src/hello.txt", content: "hello\n" }
    hook: PostToolUse # emits PreToolUse before, PostToolUse after (tool_name: Write)
  - git: commit # trailer "HQ-Task: ${task.id}"
  - git: push
  - pause_point: pushed # test harness can kill daemon/agent here
  - open_pr: { title: "[${task.id}] ${task.title}" } # via provider, like `gh pr create`
  - mcp: write_handoff
    args: { taskId: "${task.id}", summary: "Adds hello.txt", howToTest: ["cat src/hello.txt"] }
  - usage: { model: fake-small, input: 1200, output: 300 }
  - hook: Stop
  - wait_for: { pr_state: merged, timeoutMs: 30000 }
  - hook: SessionEnd
```

Step types: `hook`, `mcp` (with optional `save` and `expect: { error: <code> }` for negative tests),
`write`, `git` (`branch | commit | push`), `open_pr`, `usage`, `pause_point`, `wait_for`, `sleep`,
`exit` (`code`, to simulate crashes), `stall` (no output, for future watchdog tests).

**Runner behaviour**

- **Idempotent steps.** Every step checks its effect first (branch exists locally/remotely, file content
  equal, commit with the trailer already on the branch, PR for the branch already open). On restart the
  runner replays from step 1 and skips completed effects. It keeps no hidden progress file, so resume
  correctness depends only on what HQ gives back (`get_my_task`, the resume prompt) and on git — the same
  information a real agent has.
- **Hooks are fire-and-forget**, like Claude Code hooks: a failed POST is logged and dropped. HQ must not
  depend on every hook arriving (S2 proves this).
- **MCP calls retry** with exponential backoff up to a limit, as a model would retry a failed tool call.
- **Pause points.** When the env var `KDSAH_FAKE_PAUSE=<name>` is set by the harness, the runner writes
  `.fake-agent/paused-<name>` and waits for the file to be removed — lets tests kill things at exact
  points without sleeps.
- **Deterministic.** No randomness; time only for backoff; all output is JSON lines on stdout for the
  harness and session host.

**Session host.** `ChildProcessSessionHost` spawns the launch command detached, tracks pid in
`projects/<id>/agents/<agent>/.fake-agent/pid`, `isAlive` = pid check (survives a daemon restart, like tmux),
`write` appends to `.fake-agent/inbox-nudge` (the fixed wake nudge only), `onOutput` tails stdout, `kill`
terminates. It is exported from the adapters-agent testing subpath and never used for real CLIs.

## 5. Decisions taken (no question needed)

- HTTP: Fastify + `@fastify/websocket` (spec allows Fastify or Hono; Fastify's inject makes route tests cheap).
- SQLite: better-sqlite3 (`node:sqlite` is still experimental on Node 22); Drizzle as §1.5 requires.
- No CLI framework: `node:util parseArgs` and `node:readline` keep the CLI dependency-free.
- Daemon discovery uses the authenticated `GET /api/projects` with the local token; no new health route.
- Browser token is minted and rotated each start in Phase 0; how the browser receives it is designed with
  the UI in Phase 3.
- Scenario tests live in root `tests/scenario/` because they span daemon, CLI and adapters.
- Test-only code (memory storage, local bare provider, fake agent, child-process host) ships behind
  `testing` subpath exports and is never wired by `daemon/main.ts` in production.

## 6. Open questions (also in docs/open-questions.md)

| #    | Question                                                                                                                                              | Suggested default                                                                                                              |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| OQ-1 | The gate needs thin slices of Phase 1/2 work (tokens, hooks, 4 MCP tools, PR poller, merge action, recovery). Build them in Phase 0?                  | Yes, thin and behind the HLD seams, as in §2                                                                                   |
| OQ-2 | Checks and gates are Phase 2. How does a Phase 0 task get from `checks` to `ready_to_merge`?                                                          | Pass-through `GateRunner`: no checks configured, no gates required → straight to the merge action                              |
| OQ-3 | `AgentAdapter.id` is `'claude-code' \| 'codex'` and `GitProvider.kind` is `'github' \| 'gitlab'`. The fake agent and local bare provider need values. | ADR 0001: add `'fake'` and `'local'` as test-only values, exported only from `testing` subpaths                                |
| OQ-4 | "Snapshot + replay" needs a place to store snapshots; §1.5 has no `snapshots` table and `project.db` has no `schema_version`.                         | ADR 0002: add `snapshots(projection PK, last_event_id, version, state JSON, at)` and `schema_version` to `project.db`          |
| OQ-5 | `core` must be pure, but the checklist puts the SQLite event store in `core`. Where does SQLite code live?                                            | Store logic in `core` over an `EventStorage` port; SQLite + Drizzle adapter in `packages/daemon/src/storage/` (no new package) |
| OQ-6 | §2.2 defines payloads for only 3 of 30 event types.                                                                                                   | P0-02 task plan proposes all payload shapes for your approval before code                                                      |
| OQ-7 | §1.5 has no `project.paused` / `project.resumed` events, but "every state change is an event".                                                        | Add both events (in ADR 0002) and also set `projects.status` in global.db                                                      |
| OQ-8 | What is the "bare Linux" CI job?                                                                                                                      | `node:22-bookworm-slim` container: no gh, glab, tmux or Docker; proves core tests pass and `doctor` reports missing tools      |
| OQ-9 | Formula for "suggested max agents from RAM and CPU" (§1.17) is not given.                                                                             | `max(1, min(cpus - 1, floor((totalRamGB - 4) / 2)))`, shown as a suggestion the user can change                                |

## 7. Risks

- **Native SQLite on Windows / bare Linux.** better-sqlite3 prebuilds may be missing → CI catches it in P0-03;
  fallback `node:sqlite` behind the same port.
- **Process kill semantics differ on Windows.** S2–S4 use detached processes and `TerminateProcess`; P0-10
  tests the session host on Windows first.
- **Scope creep from the thin slices.** Each slice implements only what S1–S4 exercise; anything else waits
  for its phase.
- **MCP SDK Streamable HTTP inside Fastify.** Spike at the start of P0-09; fallback is a separate Node
  `http` handler mounted on the same port.

## Results (2026-12-01)

| Task                     | PR                                 | Notes                                                    |
| ------------------------ | ---------------------------------- | -------------------------------------------------------- |
| P0-01 Monorepo, CI       | #3 (#2 merged into the wrong base) | 4-OS CI incl. bare Linux; core purity lint rule          |
| P0-02 shared schemas     | #4                                 | 32 events (ADR 0002), configs, ports                     |
| P0-03 Event store        | #5                                 | SQLite WAL adapter, contract suite                       |
| P0-04 Projections        | #6                                 | §2.1 enforced at append; property test (ADR 0003)        |
| P0-05 Daemon lifecycle   | #7                                 | lock, Host check, auth bypass found and fixed (ADR 0004) |
| P0-06 Registry + API     | #8                                 | WS stream exactly-once (ADR 0005)                        |
| P0-07 CLI                | #9                                 | detached daemon, doctor, real-process tests              |
| P0-08 Local git provider | #10                                | test-only (ADR 0001)                                     |
| P0-09 Tokens, hooks, MCP | #11                                | stateless Team MCP, ACL table                            |
| P0-10 Fake agent         | #12                                | idempotent resume, allowlisted env                       |
| P0-11 Flow + recovery    | #13                                | reconcile, merge action, recovery (ADR 0006)             |
| P0-12 Gate scenarios     | this PR                            | S1–S4 with real processes                                |

Every PR had an independent review; all findings were fixed before merge (several real bugs: an auth
bypass via percent-encoded paths, lock races, a WebSocket that blocked shutdown, a merge of an unchecked
head, agent processes inheriting the daemon's secrets).

Gate (`tests/scenario/gate.test.ts`), real daemon process + detached fake-agent processes + real git:
S1 no crash · S2 daemon hard-killed after the push · S3 daemon and agent killed after the PR · S4
daemon hard-killed while the PR is merged on the provider. Each checks: task done and PR merged; one
`pr.opened`/`pr.merged`/`task.assigned`; snapshot + tail equals a full replay; every transition legal.
Mutation check: with recovery disabled the gate fails.
