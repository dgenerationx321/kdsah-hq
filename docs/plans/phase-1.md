# Phase 1 — Agents and Git (phase plan)

Spec: full-project.md §1.6, §1.7, §1.8, §1.11, §1.13, §1.21 (Phase 1), §2.2, §2.4, §2.6.
Also consulted: §1.5 (event types, accounts table), §1.12 (pre-push hook, handoff), §1.17 (setup checks),
§1.20 (packages, stack), §2.3 (accounts route, WS `term` messages), §3.3 (Phase 1 prompt), §3.4.
What exists: docs/plans/phase-0.md (Phase 0 gate signed off by the user on 2026-12-01).

Status: In progress (autonomous mode)
Stopped at / next step: P1-01…P1-05 merged (#16, #18, #19, #20, #21); P1-17 merged (#22); P1-06 merged (#23); P1-07 merged (#25); P1-08 merged (#26); P1-09 merged (#27); P1-10 merged (#28); P1-11 in review.

---

## 1. Goal and gate

Replace Phase 0's stand-ins with the real agent and git machinery, behind the seams that already exist
(`AgentAdapter`, `SandboxAdapter`, `SessionHost`, `GitProvider`, `SecretStore`):

> **Gate:** real Claude Code and Codex agents each open a PR/MR on GitHub and on GitLab, in sbx and in
> Lite mode; scenario tests prove that impersonation, writes outside task files, blocked domains and
> pushes to the default branch are stopped.

The gate has two halves:

1. **Automated (CI, every OS):** scenario tests with the fake agent driving the _real_ enforcement:
   - P1-I1 impersonation: an agent's token cannot act as another agent or the lead (MCP + hooks).
   - P1-I2 out-of-scope write: `PreToolUse` denies a write outside the task's `files` or under another
     task's lock; the lead's writes to code are denied.
   - P1-I3 blocked domain: the Lite proxy refuses an unlisted domain and logs it; `PreToolUse` denies
     `curl`/web-fetch to it; `request_access` → user grant → allowed → grant expiry → blocked again.
   - P1-I4 default branch: a push to the default branch and a `--force` push are stopped three ways
     (pre-push hook in the clone, `PreToolUse`, and provider protection, checked with recorded API
     fixtures).
2. **Real-account run (manual, with the user):** one real Claude Code agent and one real Codex agent
   each open a PR on GitHub and an MR on GitLab, in sbx and in Lite mode (8 runs). This uses the user's
   accounts, so it waits for the user (CLAUDE.md stop point; OQ-10). A runbook script records the
   evidence (PR/MR URLs, event log excerpts).

No unit test touches the network or a real account. Adapters are proven with **contract tests** against
fixtures shaped like real hook payloads, CLI output and API responses (OQ-10 says where the fixtures
come from).

## 2. What changes from Phase 0

| Phase 0 stand-in                      | Phase 1                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| ACL with 4 tools                      | Full §1.8 ACL table; Phase 1 tools implemented (P1-03)                       |
| `PreToolUse` always "allow"           | Pure guard engine in `core` + per-CLI decision output (P1-04)                |
| Plain clone workspace                 | Workspace with generated config, `info/exclude`, pre-push/pre-commit (P1-07) |
| `ChildProcessSessionHost` (fake only) | tmux (macOS/Linux) and node-pty (Windows) hosts + headless buffers (P1-06)   |
| Fake agent only                       | Claude Code (P1-08) and Codex (P1-09) adapters                               |
| No sandbox                            | Lite (P1-11) and sbx (P1-12) sandbox adapters                                |
| `LocalBareGitProvider` only           | GitHub (P1-13) and GitLab (P1-14) providers                                  |
| `SecretStore` in-memory/test          | OS keychain store, accounts API, sign-in queue (P1-05)                       |
| No network control                    | Allowlist layers, `network.yaml`, grants with expiry, Lite proxy (P1-10/11)  |

Phase 2 items stay out: scheduler, planner tools (`create_task`, `propose_team`, …), checks runner and gate
agents, watchdog, cost. Their ACL rows exist (the table is the policy); their handlers come in Phase 2.

## 3. Task list (one PR each, in order)

| #     | Branch                      | Title                                                       | Depends on |
| ----- | --------------------------- | ----------------------------------------------------------- | ---------- |
| P1-01 | `feat/p1-contracts`         | `shared`: Phase 1 events, config schemas, MCP tool schemas  | —          |
| P1-02 | `feat/p1-messages-inbox`    | Messages and Inbox projections (messages, access requests)  | 01         |
| P1-03 | `feat/p1-team-mcp`          | Full Team MCP: ACL table, Phase 1 tools, identity checks    | 02         |
| P1-04 | `feat/p1-pretooluse`        | `PreToolUse` guard engine (core) + hook decisions (daemon)  | 01         |
| P1-05 | `feat/p1-secrets-accounts`  | Keychain `SecretStore`, accounts API, sign-in queue         | 01         |
| P1-06 | `feat/p1-session-hosts`     | tmux and node-pty session hosts, headless terminal buffers  | 01         |
| P1-07 | `feat/p1-workspace`         | Agent workspace: generated files, git hooks, identity rules | 04         |
| P1-08 | `feat/p1-claude-code`       | Claude Code adapter + hook bridge                           | 06, 07     |
| P1-09 | `feat/p1-codex`             | Codex adapter                                               | 08         |
| P1-10 | `feat/p1-network`           | Allowlist layers, `network.yaml`, grants, `request_access`  | 03         |
| P1-11 | `feat/p1-lite-sandbox`      | Lite sandbox: proxy, credential helper, denylist            | 05, 10     |
| P1-12 | `feat/p1-sbx-sandbox`       | sbx sandbox adapter                                         | 05, 10     |
| P1-13 | `feat/p1-github`            | GitHub provider (REST + GraphQL, conditional requests)      | 05         |
| P1-14 | `feat/p1-gitlab`            | GitLab provider (incl. self-hosted base URL)                | 13         |
| P1-15 | `feat/p1-runtime-wiring`    | Daemon wiring: real runtimes per project, setup checks      | 08–14      |
| P1-16 | `feat/p1-gate`              | Gate scenarios P1-I1…I4, real-account runbook               | 15         |
| P1-17 | `feat/p1-passkey-approvals` | Passkey approvals (OQ-13, ADR 0011; built after P1-05)      | 05         |

Each task follows §3.2 with its own `docs/plans/p1-NN-<slug>.md`, tests first for core logic, and the
CLAUDE.md autonomous loop (PR → independent review → 4-OS CI green → merge).

---

### P1-01 `shared`: Phase 1 events, config schemas, MCP tool schemas

- **Events (ADR 0007):** §1.7 says "grants are events with expiry" but §1.5 has no event for them, and the
  access flow needs request/grant facts. Add `access.requested` (kind, value, reason, taskId),
  `access.granted` (scope: hour | agent | project; `expiresAt` only for hour), `access.revoked`
  (reason: expired | user); a denial is the existing `action.resolved { denied }`. `account.signin`
  (account, agent, status) for the sign-in queue; extend `tool.used` with the guard decision
  (`allowed | denied`, rule id). Every new event gets a zod schema and a fixture; projection handling
  lands in P1-02.
- **Config:** `.kdsah-hq/network.yaml` schema (preset, project, roles, agents; versioned), account
  metadata schema (provider, kind, label, `secret_ref`), `sandbox.mode` in agent rows (§1.5 already has
  `sandbox_mode`).
- **MCP:** every §2.4 schema (`createTask`, `proposeTeam`, `sendMessage`, `writeHandoff`, `requestAccess`,
  `submitGateReport`) plus inputs for `check_inbox`, `ask_user`, `read_plan`, `list_workers`,
  `set_priority`.
- **Tests:** schema round-trips, fixtures parse, plain-sentence validation messages.

### P1-02 Messages and Inbox projections

- Projections `messages` (thread, kind, delivered; SQLite table from §1.5) and `access` (requests
  pending | granted | denied, grants active | revoked, linked to their Inbox item), with replay tests.
  P1-10 adds the network merge, routes and expiry sweeper on top.
- Delivery rules from §1.6: queued messages, `message.delivered` on `check_inbox` or the Stop hook.
- **Tests:** pure projection tests, replay = snapshot + tail property test extended.

### P1-03 Full Team MCP: ACL table, Phase 1 tools, identity checks

- `TOOL_ACL` gets a row for **every** §1.8 tool; a test asserts it. Tools the lead never gets (§1.8) are
  asserted absent from every role's surface.
- Implement `check_inbox`, `send_message`, `ask_user` (→ action item), `request_access` (→ action item,
  P1-10 resolves it), `read_plan` (read-only), `list_workers` (lead). Phase 2 tools return a plain
  "not available until the planner exists" error and are not advertised in `tools/list`.
- `check_inbox` / Stop-hook delivery appends `message.delivered` for a `lead` message only when the caller holds the lead role (the messages projection cannot check roles; P1-02 review), with a test. History and threads are read from the `messages` table, with an index on `(to_id, delivered_at)` and `thread_id` (ADR 0008).
- Identity: caller from its own token only; tokens of stopped agents or another project rejected
  (§2.3). Impersonation tests: agent A's token with "lead"/"B" anywhere in headers, args or URL never
  acts as anyone but A.

### P1-04 `PreToolUse` guard engine + hook decisions

- **core (pure):** `evaluatePreToolUse(ctx, call) → { decision: allow | deny, rule, reason }` with rules:
  file scope (task `files` globs + locks held by others), lead no-write, no push to the default branch,
  no `--force`/`--force-with-lease`/`+refspec`, no reading secret files (`.env*`, key files, keychain
  paths), network check for web-fetch tools and `curl`/`wget` (uses P1-10's effective list; until then
  deny-all-but-base), Lite command denylist. Shell commands are parsed with a small tokenizer (quotes,
  `&&`, `;`, `|`, subshells) — an unparseable command is denied, never guessed.
- **daemon:** the hook route answers in each CLI's decision format (Claude Code and Codex shapes from
  their hook docs), records `tool.used` with the decision. Normalised tool names per CLI
  (`Write`/`Edit`/`MultiEdit`/`Bash`/`WebFetch` vs Codex equivalents).
- **Dependency:** `picomatch` (MIT) for globs — the guard must match exactly what the task's `files`
  mean; pinned.
- **Tests:** table-driven unit tests per rule including bypass attempts (`./`, `..`, symlink-looking
  paths, case on Windows, `git -c`, `git push origin HEAD:main`, env-prefixed commands).

### P1-05 Keychain `SecretStore`, accounts API, sign-in queue

- `SecretStore` over the OS keychain (macOS Keychain, Windows Credential Manager, libsecret on Linux);
  on bare Linux without a keyring, a clear `HqError` with the fix (no plaintext fallback).
- **Dependency:** `@napi-rs/keyring` (MIT, prebuilt, no node-gyp) — pinned; ADR if its prebuilds miss
  a CI target.
- `POST /api/accounts` (§2.3): zod body; the secret goes straight to the store; global.db `accounts`
  keeps `secret_ref` only; values never read back. Redaction tests on logs.
- Sign-in queue backend: which agents need a first CLI login, open each terminal in turn (via the
  session host), tick when the CLI reports success. UI is Phase 3; Phase 1 exposes it on the API.
- **Tests:** in-memory keyring fake for unit tests; one OS test per CI runner where a keyring exists.

### P1-06 tmux and node-pty session hosts, headless buffers

- `TmuxSessionHost` (macOS/Linux): one tmux server socket under `~/.kdsah-hq`, a session per agent,
  survives daemon restart; `isAlive`, `kill` (waits for exit), output via `pipe-pane` to a log.
- `PtySessionHost` (Windows): `@lydell/node-pty` (MIT, prebuilt); agents stop with the daemon and the
  API says so (§1.6).
- `@xterm/headless` (MIT) buffer per agent so a reopened drawer gets history; WS `sub-term` /
  `unsub-term` / `term` messages (§2.3).
- `write()` accepts only the fixed wake nudge (§1.6) — a test proves any other text is refused.
- **Tests:** tmux tests run where tmux exists (CI installs it on Ubuntu/macOS; skipped-with-reason on
  bare Linux and Windows), pty tests on Windows; a shared contract suite for every `SessionHost`.

### P1-07 Agent workspace: generated files, git hooks, identity rules

- Workspace per §2.6: role file `.kdsah-hq-role.md` (ADR 0014 — HQ never touches tracked files), `.git/info/exclude` listing every generated file, regenerated on every restart.
- `pre-push` hook: rejects the default branch, `--force` and deletion of protected refs; `pre-commit`:
  secret scan (a built-in pattern set; Gitleaks proper is the Phase 2 Security gate).
- Commit identity `Meera (KDSah-HQ)` and `HQ-Task:` trailer via a `commit-msg` hook; branch naming
  `<agent>/<task-id>-<slug>` checked.
- **Tests:** real git in temp repos: each hook blocks what it must and allows a normal task push.

### P1-08 Claude Code adapter + hook bridge

- `writeConfig`: `.claude/settings.local.json` hooks, `.mcp.json` (Team MCP over Streamable HTTP with
  the agent's own token), role file, skills folder; files mode 600 where the OS supports it.
- Claude Code reads HQ's `.kdsah-hq-role.md` (appended to its system prompt) next to the repo's own
  `CLAUDE.md`, which HQ never touches (ADR 0014).
- Hook transport: a tiny `kdsah-hq-hook` bridge command (in `adapters-agent`) reads the hook JSON on
  stdin, POSTs it to `/hooks/:agentId/:event` with the agent's token, prints the decision — one
  transport for both CLIs (Codex hooks are command-only).
- `launchCommand`, `parseUsage` (transcript JSONL from `transcript_path`, resumable by offset),
  `isAuthError`, `isRateLimited` (reset time).
- **Contract tests:** fixtures of hook payloads, transcript lines and error output (OQ-10).

### P1-09 Codex adapter

- `.codex/config.toml` (mode 600): Team MCP server entry, `[[hooks.*]]` tables running the bridge, project
  trust for the workspace so project hooks load; HQ's `.kdsah-hq-role.md` through Codex's instructions
  setting (the repo's own `AGENTS.md` is never touched, ADR 0014); skills under `.agents/skills/`.
- ~~Dependency `smol-toml`~~ — not needed: only inline TOML values are written (ADR 0016).
- `parseUsage` from Codex session logs, auth and rate-limit detection.
- **Contract tests:** same shape as P1-08.

### P1-10 Allowlist layers, `network.yaml`, grants, `request_access`

- **core (pure):** `effectiveAllowlist(base, stack, role, project, grants, now)` with the layer each
  entry came from; presets strict | balanced | open; data-exfil domain warnings list.
- `request_access({kind:"domain"})` → Inbox action → `POST /actions/:id` with allow 1 h | agent |
  project | deny → `access.granted` (expiry for one-hour grants); an expiry sweeper appends
  `access.revoked { reason: expired }`. Network
  grants are never resolvable from Telegram (enforced in the action route by caller kind).
- On every grant/expiry the agent's sandbox `applyNetwork` is called.
- **Tests:** pure merge tests, expiry with an injected clock, route tests.

### P1-11 Lite sandbox: proxy, credential helper, denylist

- `LiteSandboxAdapter`: workspace folder, allowlisted env (Phase 0's), `HTTP(S)_PROXY` to an HQ-owned
  proxy on 127.0.0.1 that allows only the agent's effective domains (CONNECT host check, no TLS
  interception) and logs blocked requests; per-agent proxy credentials so logs name the agent.
- Git credential helper served by HQ per request (agent token → repo token from `SecretStore`), so no
  token sits in env or files (§1.13). The UI warning for Lite mode is data on the agent row now.
- **Tests:** proxy allow/deny/log with local HTTP servers; credential helper refuses other repos and
  stopped agents.

### P1-12 sbx sandbox adapter

- `SbxSandboxAdapter` over the `sbx` CLI (Docker Sandboxes): create per agent, workspace sync, network
  policy deny-by-default with the merged allowlist (`sbx policy …`), secrets set in sbx's store so the
  proxy injects them, stop/destroy, blocked-traffic log ingestion.
- All CLI calls go through an injected command runner; **contract tests** use recorded CLI outputs.
  Setup check: sbx present and OS supported (§1.6 table), with the fix command.
- Real sbx runs only in the real-account gate run (CI runners cannot host microVMs).

### P1-13 GitHub provider

- REST + GraphQL over `fetch` (no SDK, so conditional requests and the shared rate budget are ours):
  ETag/`If-None-Match` polling, a rate budget shared by all projects, `checkAccess`,
  `protectDefaultBranch` (branch protection), PRs, reviews, checks, merge, revert.
- Token from `SecretStore` (fine-grained single-repo by default; `gh auth token` as the advanced
  shortcut).
- **Contract tests:** recorded responses replayed by an injected fetch; 304 handling, pagination,
  secondary rate limits, permission errors in plain words.

### P1-14 GitLab provider

- Same contract over GitLab REST with a configurable base URL (self-hosted), MR vocabulary, protected
  branches, pipelines as checks.
- **Contract tests:** recorded responses incl. a self-hosted base URL with a path prefix.

### P1-15 Daemon wiring: real runtimes per project, setup checks

- Runtime chosen per project from `project.json` (provider) and each agent's row (CLI, sandbox mode,
  account): adapters injected by the daemon; `main-fake` stays the test entry.
- Setup checks (§1.17): tmux, sbx, git version, keychain, gh/glab optional; `kdsah-hq doctor` shows them.

### P1-17 Passkey approvals (OQ-13, decided by the user 2026-12-01; ADR 0011)

- A pairing code alone cannot stop a Lite-mode agent (it can run the same CLI and pair itself), so the
  user chose **passkey approvals**: every approval point needs a WebAuthn assertion with user
  verification (Windows Hello, Touch ID, a security key) for exactly that decision.
- Agents start only once a passkey exists; the first may be added only while no agent runs; later ones
  need an existing passkey's approval; `npx kdsah-hq passkeys reset` stops every agent first.
- Tests: an agent with the local token and a self-made software passkey cannot approve; challenges are
  single-use and bound to one decision; the Phase 0 gate approves with a (test) passkey.

### P1-16 Gate scenarios and real-account runbook

- Scenarios P1-I1…I4 (section 1) with the fake agent extended to emit `PreToolUse` with real tool
  inputs and to attempt the forbidden actions; Lite proxy and git hooks are real.
- `docs/runbooks/phase-1-gate.md` + a script for the 8 real runs; the run itself waits for the user.
- Gate checklist includes a green run of the manual `macos` workflow (ADR 0013).

---

## 4. Decisions taken (no question needed)

- One hook transport for both CLIs: the `kdsah-hq-hook` bridge command (Codex hooks are command-only).
- GitHub/GitLab over `fetch` rather than SDKs, so polling, ETags and the rate budget stay under our
  control and testable with recorded responses.
- Shell commands in `PreToolUse` are tokenised; anything the tokenizer cannot parse is denied.
- Access events (`access.*`, `account.signin`) are added by ADR 0007 (small technical gap in §1.5).

## 5. Open questions (also in docs/open-questions.md)

- **OQ-10** Where do contract-test fixtures come from, and when do real accounts get used? — recording
  real payloads needs the user's Claude, OpenAI, GitHub and GitLab accounts — Default: build fixtures
  from the official docs' schemas now; record real ones during the real-account gate run, with the
  user present, and replace any that differ.
- **OQ-11** How does the user connect accounts and sign agents in before the Phase 3 UI exists? — the
  real-account gate run needs it — Default: the API (`POST /api/accounts`, sign-in queue) plus the
  runbook script; no new CLI commands unless the user asks.
- **OQ-12** Which GitLab for the gate: gitlab.com, a self-hosted instance, or both? — the gate says
  "GitLab (incl. self-hosted)" — Default: gitlab.com for the real run; self-hosted covered by contract
  tests with a path-prefixed base URL.

## 6. Risks

| Risk                                                    | Mitigation                                                                      |
| ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| CLI hook/config formats change (Claude Code, Codex)     | Adapters isolate them; contract fixtures re-recorded at the gate run            |
| sbx cannot run in CI                                    | Injected command runner + recorded outputs; real runs in the gate               |
| Native deps (keyring, node-pty) on four OS jobs         | Prebuilt packages only; CI proves install on every job; ADR if one fails        |
| Lite network control is best effort                     | Shown as a warning (§1.7); `PreToolUse` checks web tools as a second layer      |
| Shell parsing gaps let a forbidden command through      | Deny on doubt; bypass-attempt table tests; git hooks as a second layer          |
| Real-account run blocked on the user's accounts/billing | Everything else is automated; the run is the last step, scheduled with the user |
