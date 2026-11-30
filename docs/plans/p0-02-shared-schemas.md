# P0-02 `shared`: errors, events, config, role files, interfaces

Spec: full-project.md §1.5 (tables, event list), §1.6 (AgentAdapter, identity), §1.7 (network.yaml),
§1.9 (team proposal, approval points), §1.10 (role file), §1.11 (GitProvider), §1.12 (handoff), §1.14
(usage, budgets), §2.1 (states), §2.2 (interfaces), §2.3 (API, WS), §2.4 (MCP schemas), §2.6 (config files),
§2.8 (errors). Phase plan: docs/plans/phase-0.md → P0-02 (OQ-6, OQ-7).
Goal: one package that holds every type and zod schema the other packages share — events, ids, states,
config files, role files, API bodies, ports — with no I/O and no runtime deps beyond zod and yaml.
Branch: `feat/p0-shared-schemas`
Status: In review (approved 2026-11-30, D1–D3 accepted)
Stopped at / next step: implemented, all checks green locally; PR open. Next: P0-03 event store.

## Files (`packages/shared/src/`)

| File                     | Holds                                                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `errors.ts`              | `HqError`, `HqErrorCode`, `isHqError()`                                                                                 |
| `ids.ts`                 | id schemas and branded types, `Actor`, `RelPath`                                                                        |
| `states.ts`              | `TaskStatus`, `AgentStatus`, `PrState`, `GateKind`, `Size`, `RoleId`                                                    |
| `events/common.ts`       | `Usage`, `GateReport`, `Finding`, `JsonValue`                                                                           |
| `events/*.ts`            | one file per area: project, plan, team, agent, task, message, pr, gate, action, cost, ops                               |
| `events/index.ts`        | `HqEventSchema` (discriminated union on `type`), `HqEvent`, `EVENT_TYPES`, `StoredEvent`                                |
| `config/project-json.ts` | §2.6 `project.json` v1 + `migrateProjectJson()`                                                                         |
| `config/team-yaml.ts`    | `team.yaml` v1                                                                                                          |
| `config/network-yaml.ts` | `network.yaml` v1 (§1.7)                                                                                                |
| `config/daemon-json.ts`  | `daemon.json` v1 (§1.4)                                                                                                 |
| `config/role.ts`         | role file v1 (§1.10)                                                                                                    |
| `config/parse.ts`        | `parseConfig(schema, text, format)`: JSON/YAML text → validated value or `HqError`                                      |
| `mcp.ts`                 | §2.4 schemas verbatim (`createTask`, `proposeTeam`, `sendMessage`, `writeHandoff`, `requestAccess`, `submitGateReport`) |
| `api.ts`                 | Phase 0 HTTP bodies and WS messages (§2.3)                                                                              |
| `ports.ts`               | §2.2 interfaces, `AgentAdapter`, `GitProvider`, `EventStorage`, `Clock`, `IdGen`, `Random`, `Logger` + their data types |
| `index.ts`               | named re-exports                                                                                                        |

Plus: `docs/adr/0002-snapshots-and-project-pause-events.md` and the matching §1.5 edit in
`docs/full-project.md` (the snapshot table itself is built in P0-03; the ADR covers both so the spec
changes once).

## Ids and shared enums

- `ProjectId`: `/^[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{6}$/` (e.g. `shopkart-7f3a2c`)
- `AgentId`: `/^[a-z][a-z0-9-]{1,31}$/` (the agent's slug, e.g. `meera`, also used in branch names);
  reserved and rejected: `user`, `hq`, `lead`, `all`
- `TaskId`: `/^M\d+-T\d+$/` (§2.4); `MilestoneId`: `/^M\d+$/`
- `Actor`: `'user' | 'hq' | AgentId`
- `RelPath`: §2.4 (no leading `/`, no `..`); also rejects `\` and drive letters (`C:`) so Windows paths
  cannot slip in
- `TaskStatus` (§2.1): `todo, assigned, in_progress, checks, gates, ready_to_merge, done, reverted,
blocked, cancelled`
- `AgentStatus` (§2.1): `provisioning, signing_in, idle, working, needs_input, paused, stuck, offline,
stopped`
- `RoleId`: the seven v1 ids — `lead, pm, frontend-dev, backend-dev, qa, security-engineer, reviewer`
  (§1.10, §2.4)
- `GateKind`: `checks | qa | security | review` — **decision for you (D1):** HQ's own lint/typecheck/test/
  build run (§1.12) is recorded as gate `checks` so `gate.*` events and the `gate_runs` table cover it
  without new event types
- `Size`: `S | M | L`, stored as 1/2/3 in the `tasks.size` column
- `AgentCli`: `claude-code | codex` (AgentAdapter ids). The team proposal's `cli: claude | codex` (§2.4)
  maps `claude → claude-code` at hire time

## Event payloads (OQ-6 — for your approval)

Shape rule, from §2.2: each event is a flat object `{ type, ...fields }`. `StoredEvent` =
`{ id, at, actor, agentId?, taskId?, type, payload }`, where `agentId`/`taskId` columns are copied from
the payload fields of the same name (for the §1.5 indexes) and `payload` is everything except `type`.
No payload ever carries a secret, a token or raw command output.

**Project and plan**

| Type                         | Fields                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| `project.created`            | `projectId, name, repoRoot, remoteUrl?, provider?: github\|gitlab, defaultBranch`                       |
| `project.paused` (ADR 0002)  | `reason: user \| emergency \| budget`                                                                   |
| `project.resumed` (ADR 0002) | —                                                                                                       |
| `prd.ingested`               | `source: pdf \| markdown \| paste, path` (repo-relative, `docs/prd/prd.md`), `sha256`                   |
| `spec.approved`              | `path` (`docs/prd/spec.md`), `actionId`                                                                 |
| `plan.created`               | `milestones: { milestoneId, title, position, acceptance: string[] }[]` (tasks follow as `task.created`) |
| `milestone.completed`        | `milestoneId, actionId?` (the milestone-review approval)                                                |

**Team and agents**

| Type            | Fields                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------- |
| `team.proposed` | `proposalId, actionId, proposal` (= §2.4 `proposeTeam`)                                     |
| `team.approved` | `proposalId, actionId, agents` (final list after user edits), `edited: boolean`             |
| `agent.hired`   | `agentId, name, role, cli, modelTier?, sandboxMode: sbx \| lite, accountId?, tokenHash`     |
| `agent.state`   | `agentId, status: AgentStatus, reason?, resetAt?, sessionId?, tokenHash?, restarted?: true` |

`tokenHash` is a SHA-256 of the agent token (never the token). It is in events because the `agents`
projection must be rebuildable from the log (§1.5); a restart rotates the token (§1.6), so `agent.state`
with `restarted: true` carries the new hash. `reason` is a short enum:
`rate_limit, budget, user, project, auth, permission_prompt, ask_user, watchdog, session_lost`.

**Tasks and messages**

| Type                | Fields                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `task.created`      | `taskId, milestoneId, title, body, role, files, needs, size, acceptance, shared` (= §2.4 `createTask` + ids)                              |
| `task.assigned`     | `taskId, agentId, branch` (`<agent>/<task-id>-<slug>`, §1.11)                                                                             |
| `task.status`       | `taskId, from, to, reason?` (`from` lets the projection reject stale transitions)                                                         |
| `task.reverted`     | `taskId, prNumber, revertPrNumber`                                                                                                        |
| `message.sent`      | `messageId, threadId, fromId, toId, kind, body` (kinds §2.4)                                                                              |
| `message.delivered` | `messageId, agentId, via: check_inbox \| stop_hook`                                                                                       |
| `handoff.written`   | `taskId, agentId, summary, howToTest, risky, leftOut, files` (§1.12)                                                                      |
| `tool.used`         | `agentId, taskId?, tool, target?` — `target` is a repo-relative path or a ≤ 120-char redacted command summary; never full input or output |

**PRs and gates**

| Type           | Fields                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `pr.opened`    | `prNumber, taskId?, branch, title, headSha, url?` (also emitted for a new push: `headSha` changes) |
| `pr.merged`    | `prNumber, taskId?, mergeSha, by: user \| auto`                                                    |
| `gate.started` | `prNumber, gate, runId, round`                                                                     |
| `gate.passed`  | `prNumber, gate, runId, round, report`                                                             |
| `gate.failed`  | `prNumber, gate, runId, round, report` (§2.2 shape + run ids)                                      |

`report` = `GateReport` = §2.4 `submitGateReport` without `prNumber` (`verdict, findings[]`). For gate
`checks` the findings are one per failed command with a ≤ 2 KB redacted output tail.

**Actions, cost, operations**

| Type                | Fields                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `action.created`    | `actionId, kind, title, body?, agentId?, taskId?, prNumber?, ref?`                                                     |
| `action.resolved`   | `actionId, resolution: approved \| edited \| denied \| answered, by: user \| autopilot, payload?: JsonValue`           |
| `usage.recorded`    | `agentId, taskId?, usage` (§2.2) — `Usage = { model, inputTokens, outputTokens, cacheRead, cacheWrite, usdEstimate? }` |
| `budget.warning`    | `scope: daily \| project, level: 80 \| 100, spentUsd, limitUsd`                                                        |
| `ratelimit.paused`  | `agentId, accountId?, resetAt?`                                                                                        |
| `ratelimit.resumed` | `agentId`                                                                                                              |
| `watchdog.stuck`    | `agentId, taskId?, strike: 1 \| 2 \| 3, action: nudge \| restart \| escalate, idleMinutes`                             |
| `emergency.stop`    | `scope: project \| all`                                                                                                |

`action.created.kind` — the four approval points (§1.9) plus the other Inbox items the spec names:
`spec, team, merge, milestone, question` (ask_user), `access` (request_access), `auth` (expired login,
§1.6), `budget` (§1.14), `escalation` (round limits, watchdog, §2.5).

**Not added (noted for later phases):** network grants "are events with expiry" (§1.7) but there is no
grant event in §1.5; Phase 1 decides (ADR) whether that is `action.resolved` payload or a new
`access.granted`/`access.expired` pair.

## Config and role files

- `project.json` v1: exactly the §2.6 example. `provider.kind: github | gitlab`, `provider.repo`,
  optional `provider.baseUrl` (self-hosted GitLab, §1.11). `checks` all optional, `mode: copilot |
autopilot`, `limits` with defaults (`maxParallel 3`, `maxGateRounds 3`; budget optional).
  `migrateProjectJson(unknown)` → v1 or `HqError('CONFIG_VERSION_UNSUPPORTED')` for a newer version.
- `team.yaml` v1: `version, agents: { id, name, role, cli, modelTier?, account? (label only) }[]`.
- `network.yaml` v1: §1.7 example + `version: 1` (§2.6 says every file has one; the example omits it, so a
  missing version is read as 1). Domains validated as hostnames, no scheme, no path.
- `daemon.json` v1: `version, pid, port, startedAt, cliVersion, localToken`.
- Role file v1: the §1.10 example schema (`id, label, type, mission, model_tier, inputs, outputs,
permissions.read/write (RelPath globs), tools, skills { source, skill, ref (40-hex SHA) }, checklist,
watchdog.idle_minutes, gate?, escalation`), snake_case as written in the spec.

## API (Phase 0 subset, §2.3)

`RegisterProjectBody` (`{ path }`, absolute local path; URL clone waits for Phase 1),
`RegisterProjectConflict` (`{ code: 'PROJECT_REMOTE_EXISTS', existingId, options }`),
`ResolveActionBody` (`{ decision: approve | edit | deny | answer, payload? }`),
WS server messages (`events`, `term`, `limits`) and client messages (`sub-term`, `unsub-term`,
`resume-from`), `ErrorBody` (`{ code, message, fix? }`).

## Ports (`ports.ts`)

§2.2 interfaces exactly, plus §1.6 `AgentAdapter` and §1.11 `GitProvider`. Their data types are defined
at the smallest size the spec supports and grow in the phase that uses them: `Agent` (= `agents` row),
`PullRequest`/`PR` (`number, branch, title, state, headSha, url?`), `CheckResult`, `Assignment`
(`taskId, agentId`), `WatchdogAction`, `SandboxHandle`, `SecretRef` (opaque branded string), `HookEvent`,
`RateLimitInfo` (`resetAt?`), `Notification`, `NotificationAction`, `Review`, `CheckStatus`.
New ports for Phase 0: `EventStorage` (P0-03 fills in the body), `Clock` (`now(): Date`), `IdGen`,
`Random` (`bytes(n)`), `Logger` (pino-compatible subset, so `core` logs without importing pino).

## Errors

`HqError extends Error { code: HqErrorCode; fix?: string }`, `cause` kept for logs. Initial codes:
`VALIDATION_FAILED, CONFIG_INVALID, CONFIG_VERSION_UNSUPPORTED, ILLEGAL_TRANSITION, EVENT_INVALID,
NOT_FOUND, UNAUTHORIZED, FORBIDDEN, CONFLICT, PORT_IN_USE, DAEMON_OUTDATED, GIT_FAILED, PR_NOT_OPEN,
INTERNAL`. Codes are added by the task that first throws them. zod issues are turned into one plain
sentence per issue ("tasks[0].size must be S, M or L") because agents and users read them (§2.4).

## Tests

- Events: `EVENT_TYPES` equals the §1.5 list + the two ADR events (test holds the list literally, so a
  missing or extra type fails); one valid fixture per type parses and round-trips through
  `toStored()/fromStored()`; `agentId`/`taskId` are lifted into the stored columns; unknown type, extra
  unknown field (schemas are `.strict()`), bad ids and a payload containing a field named `token`
  rejected.
- Ids: reserved agent ids, `RelPath` rejects `/x`, `../x`, `a\b`, `C:x`; `ProjectId` format.
- Config: §2.6 `project.json` example, §1.7 `network.yaml` example and §1.10 role example parse
  (copied from the spec verbatim into fixtures); missing `version` in `network.yaml` → 1; future version
  → `CONFIG_VERSION_UNSUPPORTED`; YAML syntax error → `CONFIG_INVALID` with a line number.
- MCP schemas: the §2.4 examples (and the §1.9 team proposal JSON) parse; too-short title and an escaping path
  rejected with readable messages.
- Errors: `isHqError` narrowing; zod-to-sentence formatter output for nested paths.
- Architecture: a test asserts `packages/shared/package.json` has only `zod` and `yaml` as dependencies.

## Acceptance

- `pnpm lint && pnpm typecheck && pnpm test` green locally and in CI.
- Every event type in §1.5 (+ ADR 0002) has a schema, a fixture and a test.
- ADR 0002 written; §1.5 in `docs/full-project.md` lists `project.paused`, `project.resumed` and the
  `snapshots` table, and `project.db` gets `schema_version`.
- Changeset for `@kdsah-hq/shared` (first behaviour in a package).

## Dependencies

| Package | Version | Licence | Why                                      |
| ------- | ------- | ------- | ---------------------------------------- |
| zod     | 4.6.7   | MIT     | Validation everywhere (CLAUDE.md, §1.20) |
| yaml    | 2.9.1   | ISC     | `team.yaml`, `network.yaml`, role files  |

## Decisions for you

- **D1** `checks` as a `GateKind` (above). Alternative: new `checks.started/passed/failed` events (ADR).
- **D2** `tokenHash` in `agent.hired` / `agent.state` events so the agents projection is rebuildable.
  Alternative: keep hashes only in a non-event table (breaks "tables are projections").
- **D3** Everything else in the payload tables above.

## Risks

- Payload shapes will be wrong in places once Phase 1/2 use them; changes after this PR go through the
  §3.4 rule (schema + projection + test) and an ADR if they alter §1.5.
- zod 4 + `exactOptionalPropertyTypes` friction in inferred types → handled with explicit
  `.optional()` output types; caught by typecheck.

## Implementation notes

- **`StoredEvent` shape refined:** `StoredEvent = HqEvent & { id, at, actor }` (flat), so projections
  narrow on `e.type` and read fields directly. The database row shape is `EventRow` / `NewEventRow`
  (`payload` as JSON text), converted by `toEventRow()` / `fromEventRow()`. A test asserts no event
  field is named `id`, `at`, `actor` or `token`.
- **§2.2 interfaces kept verbatim.** `Projection<S>` has no initial state in the spec; P0-04 passes the
  initial state when registering a projection instead of changing the interface.
- `EventStorage` and `SnapshotRow` are defined here so P0-03 builds against them.
- Role files and `network.yaml` read a missing `version` as 1 (§2.6 says every file is versioned; the
  spec examples omit it).
- `createTask` allows size `L` exactly as §2.4 does; the "L must be split" rule is the lead skill's and
  HQ validator's job (Phase 2), not the schema's. The earlier line in Tests was corrected.
- §1.10 role example placeholders (`<owner>/<repo>`, `<commit-sha>`) are replaced with concrete values
  in the test fixture.
- Invalid actors throw `HqError('EVENT_INVALID')`, not a raw zod error.

## Results

`pnpm lint` clean · `pnpm typecheck` clean · `pnpm test`: 13 files, 184 tests passed (shared: 174).

## Follow-ups

- Network grant events (§1.7) — Phase 1 ADR.
- `testing/event-fixtures.ts` is not exported yet; P0-04 exposes it through a `testing` subpath when
  projections need it.
