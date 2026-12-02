# Open questions

One line each: question — why it blocks — suggested default. Details in docs/plans/phase-0.md §6.

Resolved 2026-11-30: OQ-1 … OQ-9 — suggested defaults accepted with the Phase 0 plan.

- [x] OQ-1 Build thin Phase 1/2 slices (tokens, hooks, 4 MCP tools, PR poller, merge action, recovery) in Phase 0? — the Phase 0 gate cannot pass without them — Yes, thin and behind HLD seams.
- [x] OQ-2 How does a Phase 0 task move checks → ready_to_merge without the Phase 2 gate pipeline? — blocks P0-11 — Pass-through GateRunner (no checks, no gates).
- [x] OQ-3 AgentAdapter.id / GitProvider.kind have no value for the fake agent and local bare provider — blocks P0-08, P0-10 — ADR 0001 adds test-only 'fake' and 'local'.
- [x] OQ-4 No snapshots table or project.db schema_version in §1.5 — blocks P0-03/04 — ADR 0002 adds both.
- [x] OQ-5 Where does SQLite code live given core must be pure? — blocks P0-03 — EventStorage port in shared, SQLite adapter in packages/daemon/src/storage.
- [x] OQ-6 §2.2 defines payloads for only 3 of 30 event types — blocks P0-02 — P0-02 plan proposes all shapes for approval.
- [x] OQ-7 No project.paused / project.resumed events — blocks P0-06 pause/resume — add both events (ADR 0002).
- [x] OQ-8 What is the "bare Linux" CI job? — blocks P0-01 CI — node:22-bookworm-slim container without gh/glab/tmux/Docker.
- [x] OQ-9 Formula for suggested max agents is not given — blocks P0-07 doctor — max(1, min(cpus-1, floor((ramGB-4)/2))).

Phase 1 (details in docs/plans/phase-1.md §5). Resolved 2026-12-01: OQ-10 … OQ-12 — suggested defaults accepted.

- [x] OQ-10 Where do contract-test fixtures come from, and when are real accounts used? — recording needs the user's Claude, OpenAI, GitHub and GitLab accounts — Fixtures from official docs now; record real ones at the real-account gate run with the user.
- [x] OQ-11 How are accounts connected and agents signed in before the Phase 3 UI? — the real-account gate run needs it — API (POST /api/accounts, sign-in queue) + runbook script; no new CLI commands.
- [x] OQ-12 Which GitLab for the gate run: gitlab.com, self-hosted, or both? — gate says GitLab incl. self-hosted — gitlab.com for the real run; self-hosted via contract tests.
- [x] OQ-13 (resolved 2026-12-01: passkey approvals — revised from paired-browser after a pairing code proved insufficient; after the security review the user chose an honest Lite mode with a tamper alarm (Lite = trusted work, sbx = the hard boundary) and Telegram notifying only, with links to the browser; task P1-17, ADR 0011) In Lite mode, how far should HQ go to keep a prompt-injected agent from acting as the user? — an agent runs as the user's OS account, so it can read HQ's local token (`~/.kdsah-hq/daemon.json`) and call HQ's API, including approving its own merge; the `PreToolUse` guard refuses the plain ways but cannot read code a program runs itself (ADR 0009) — Suggested default: (a) keep Lite "best effort" with the persistent warning (as the spec says) and (b) make approval points need a token that is never on disk: the CLI hands the browser a one-time pairing code and approvals (merge, team, spec, milestone, access) are accepted only from the paired browser session; sbx stays the mode for untrusted work. Alternative: run Lite agents as a separate OS user (strong, but heavier setup on every OS).
- [x] OQ-14 Claude Code asks "Do you trust the files in this folder?" the first time it runs in a new folder, and every agent clone is a new folder — no hook runs until it is answered, so a fresh agent waits — blocks unattended Claude Code starts (P1-15) — Suggested default: HQ marks each agent workspace as trusted in Claude Code's own config (`~/.claude.json`, the per-project `hasTrustDialogAccepted` flag) when it creates the workspace, and removes the entry when the agent is removed; alternative: the user accepts it once per agent in the "Sign in agents" queue terminal. — **Decided by the user 2026-12-02: HQ marks it trusted** (ADR 0022).
- [ ] OQ-15 What do the network presets mean? §1.7 names `strict | balanced | open` but does not define them — built with the suggested default, tell me to change it (ADR 0017) — Suggested default: strict = base layer (AI provider, git host, package registries) + the project's own list in `network.yaml` + the user's grants; balanced (default) = strict plus the stack and role layers; open = every domain allowed, with a warning in the UI.
- [x] OQ-16 (decided by the user 2026-12-03) The Phase 1 gate asks for eight real-account runs; only run 1 (Claude Code · GitHub · Lite) could be done — the user has no Codex, no GitLab project set up and no machine that runs Docker Sandboxes yet. — **Decision: Phase 1 partially signed off; Phase 2 starts; runs 2–8 are deferred and must pass before the v1 release (Phase 4 gate).** Record: docs/gates/phase-1.md.
