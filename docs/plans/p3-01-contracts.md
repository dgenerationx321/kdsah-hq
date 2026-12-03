# P3-01 Contracts the screens need

Spec: full-project.md §2.3 (settings, agent stop), §2.6 (`project.json`, `network.yaml`), §2.1 (`stopped`),
§1.16 (snapshot once, then deltas), §1.13; ADR 0005, 0008, 0011, 0017, 0037; OQ-28, OQ-30.
Phase plan: docs/plans/phase-3.md §4.
Status: In progress
Stopped at / next step: part A merged (PR #64); part B (UI reads) built, in review.

Two PRs, because each half is large and independent:

- **Part A — `feat/p3-settings`:** project settings (OQ-28) and stopping one agent (OQ-30). ADR 0043, 0044.
- **Part B — `feat/p3-ui-reads`:** the full snapshot with redaction, events and messages paging, the PR
  diff, `passkeyId` on approvals, the Lobby summary, WS `limits`. ADR 0045.

## Part A — settings (ADR 0043)

- `shared`: `ProjectSettingsSchema` = `{ mode, limits, network: { preset, project } }` — the user-owned part
  of `project.json` (mode, limits) and `network.yaml` (preset, project list); per-role and per-agent
  domains stay in the file. Event `settings.changed { settings, source: "file" | "user", fileHash? }`.
- `core`: projection `settings` (key `current`): the settings, their source, the file hash last accepted;
  pure `wideningChanges(prev, next)` → the list of changes that give HQ more power or spend: Copilot →
  Autopilot, `maxParallel` / `maxGateRounds` / `maxAgents` up, a budget raised or removed, a new on-demand
  role, a more open preset (strict < balanced < open), a new project domain. Unit-tested first.
- Daemon:
  - Seeding: when a project's runtime opens and the log has no `settings.changed`, HQ appends one from the
    files (`source: "file"`), so existing projects keep their values.
  - `registry.config(id)` keeps the file's identity part (id, name, provider, branch, checks) and takes
    mode and limits from the projection; the network service takes preset and project list from it.
  - `GET /api/projects/:id/settings` → `{ settings, file: { settings, hash } | { error }, fileDiffers }`.
  - `PUT /api/projects/:id/settings` `{ settings, acceptFileHash?, approval? }`: narrowing changes apply at
    once; widening ones need a passkey approval bound to the project and the hash of the new settings (a
    new `settings` approval binding; `POST /api/approvals/options` takes `{ projectId, purpose: "settings",
payload }`); refused with the list of widening changes and a fix otherwise. `acceptFileHash` records
    that the user took the committed file's values.
  - HQ never writes the repo files after registration. Messages that said "raise the limit in
    project.json" now point to Settings.
  - Personal settings: Telegram toggles and quiet hours go to `~/.kdsah-hq/settings.json` with P3-12.

## Part A — stopping one agent (ADR 0044)

- `POST /api/projects/:id/agents/:agentId/stop` (browser token): the agent's session and sandbox end
  (the retire path), `agent.state stopped reason: "user"`; its task returns to `todo` with the branch kept
  (as for a lost agent) and its locks are released; the lead gets a message so it can re-plan or propose a
  new hire. The lead itself cannot be stopped this way ("pause the project instead").
- Hiring (`core`): an agent the user stopped after the last approved team keeps its slot empty — HQ does
  not hire a replacement until the next approved team change (otherwise reconciliation would undo the
  stop at once).
- Idempotent: stopping a stopped agent returns its row.

## Part B — reads for the UI (ADR 0045)

- Snapshot: every projection the UI reads (milestones, milestone reviews, spec, team proposals, approved
  team, plan draft and changes, priorities, gate runs, costs, sign-ins, watchdog, machines, settings), with
  token hashes stripped (`toView`); WebSocket `events` redacted the same way (`tokenHash` removed).
- `GET /api/projects/:id/events?before=&limit=` (≤ 500 per page, newest first, redacted).
- `GET /api/projects/:id/messages?agent=&thread=&before=&limit=` over the messages table (ADR 0008).
- The PR diff moved to P3-05 (it needs a `GitProvider` method and contract tests; ADR 0045 §8).
- Audit: an `approval.confirmed` event with the passkey's id (instead of a field on `action.resolved`,
  so settings changes are covered too and no resolver changes).
- `GET /api/projects` Lobby line per project; `GET /api/limits` and WS `limits` on change.

## Follow-ups

- Per-account agent limit (§1.4 "Account limit"): not configurable or enforced by the scheduler yet;
  `AccountUsage.maxAgents` is optional until it is (ADR 0045).
- Settings' per-role / per-agent domain lists and check commands stay file-based (ADR 0043 Consequences).

## Tests

- Core: `wideningChanges` table; settings projection; hiring keeps a user-stopped slot empty.
- Daemon: seeding from files; config and network read the projection; GET shows file drift; PUT narrowing
  without passkey, widening refused without and accepted with a bound approval (test authenticator), a
  replayed approval for other settings refused; accept file hash.
- Agent stop: session and sandbox ended, task back to `todo` with branch kept, locks released, lead told,
  no replacement hired, lead refused, idempotent, other project's agent → 404.
