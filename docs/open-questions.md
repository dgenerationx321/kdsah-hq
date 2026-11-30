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
