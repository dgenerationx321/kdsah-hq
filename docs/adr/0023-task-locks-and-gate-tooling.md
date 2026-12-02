# ADR 0023: Task locks derived from the tasks projection; Phase 1 gate tooling

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-16)

## Context

§1.8 makes `PreToolUse` deny writes "under another task's lock", and the Phase 1 gate (P1-I2) proves it.
§1.9 says "shared-file locks are taken on assignment and released on merge or abandon", and §1.5 has a
`locks` table, but the scheduler that owns them is Phase 2; until now the guard got an empty lock list.
The real-account gate run also needs an agent and a task in a project, and Phase 1 has no way to hire or
plan (the lead's tools and the team approval are Phase 2).

## Decision

1. **Locks** (`core/guards/locks.ts`, pure): the patterns held by others are every `files` and `shared`
   pattern of a task assigned to another agent and in a holding state — `assigned`, `in_progress`,
   `checks`, `gates`, `ready_to_merge`, `blocked` (released on `done`, `cancelled`, or back to `todo`). A
   lock goes to whoever was assigned first (each task's latest `task.assigned` event id): another task
   holds its patterns against an agent only if it was assigned before the agent's own task, so the first
   holder keeps working and an overlapping later task waits — two tasks never lock each other out; an
   agent with no task is held off every locked pattern. Derived from the tasks projection and the
   assignment events on each `PreToolUse`, so it can never disagree with them; the Phase 2 scheduler
   takes and releases the `locks` rows on the same events and the guard can read them then without
   changing its rule.
2. **Fake agent gate steps** (test-only): `try_tool` (ask PreToolUse and honour the answer the way Claude
   Code reads it), `mcp_try` (any Team MCP tool, accepted or refused), `hook_as` (a hook for another
   agent with one's own token), `connect` (an HTTPS tunnel through the session's Lite proxy) and
   `push_forbidden` (to the default branch, or a forced rewrite) — each fails the script on the wrong
   outcome.
3. **Gate world** (`daemon/testing/phase1-world.ts`): a real daemon, fake agents in real processes in
   Lite mode with the real proxy, the real git hooks in their clones, a local bare remote, a movable
   clock (grant expiry) and passkey approvals. The test global setup now builds the daemon too, so a
   scenario never runs a stale build.
4. **Gate-run tool** (`daemon/testing/gate-run.ts`, not a published bin): `seed` writes `agent.hired`,
   `task.created` and `task.assigned` into a registered project through HQ's event store while the daemon
   is stopped (it refuses while one answers); `evidence` prints agents, tasks, PR events, denials and
   blocked requests for the runbook. Phase 2 replaces seeding with the lead's plan and team approval.

## Consequences

- Until the Phase 2 scheduler stops overlapping assignments, an overlapping later task cannot write the
  shared files until the earlier one is merged or abandoned (it is told why: `locked-by-other`).
- The real-account run is reproducible from docs/runbooks/phase-1-gate.md without new product commands.

## Spec sections changed

None (§1.8 and §1.9 are implemented as written; the derivation is internal).
