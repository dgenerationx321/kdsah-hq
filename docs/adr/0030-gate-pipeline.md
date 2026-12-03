# ADR 0030: Gate pipeline — which gates, who reviews, what blocks, rounds and escalation

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-11)

## Context

§2.5 gives the gate pipeline: after green checks, dispatch the gates "required by the task's roles and the
project"; when all reports arrive, any fail goes back to the author with findings (rounds += 1), all pass
opens the merge item; past the round limit, escalate to the lead, then the user. §1.10's role files give
each gate `can_block`, `block_on` (severities) and `escalation.max_rounds`; `project.json` has
`limits.maxGateRounds` (default 3). Open: which gates a PR needs, which agent reviews it and how it learns
so, how HQ knows which report answers which request, what makes a report blocking, how rounds are counted
per gate, and what the escalation steps record.

## Decision

1. **Required gates.** Every gate role the project's team has (an agent of `qa`, `security-engineer` or
   `reviewer` that is not stopped) is a gate for every PR: `qa` → QA, `security-engineer` → Security,
   `reviewer` → Review. No gate agent: no gates (straight to the merge item, as before). A task cannot opt
   out; the lead adds or retires gates through the team (§1.9 re-proposal).
2. **Dispatch** (pure `core/flow/gate-pipeline.ts`). For a task in `gates`, each required gate without a
   run at the PR's current head gets one: `gate.started` (now carrying `agentId` and `headSha`) to an agent
   of that role — idle first, then the earliest hired that is not stopped, offline or paused — and a
   message from HQ telling it which PR, round and handoff. The supervisor wakes it (nudge) or starts it
   with that message, as the scheduler does. Gates run in parallel. When every required gate has passed at
   the current head, the task moves to `ready_to_merge` and the merge item opens (approval 3).
3. **Gate runs.** A `gateRuns` projection keyed by run id (PR, gate, round, agent, head, status, report).
   `get_my_task` for a gate agent returns its open runs: PR, branch, head, the task's acceptance criteria
   and the latest handoff.
4. **Reports** (`submit_gate_report`, pure `evaluateReport`). Accepted only from the agent the open run at
   the PR's current head went to; otherwise a plain refusal. The role file decides what blocks: a role
   with `can_block: false` may not fail a PR; a `fail` needs at least one finding of a `block_on`
   severity; a `pass` may not list a `block_on` finding. Refusals are written in plain sentences and
   listed in the gate skills.
5. **Fail.** `gate.failed`, the task back to `in_progress`, and a message from HQ to the author with the
   findings (≤ 4,000 characters, which gate and round first). Runs of the same round still open are left to
   finish; their reports are refused once the PR has a newer head.
6. **Rounds and escalation.** A gate's limit is the lower of its role file's `escalation.max_rounds` and
   the project's `maxGateRounds`. When a gate has failed one time more than its limit, HQ sends the lead a
   `blocker` message with the task, the gate and the last findings; when it fails again after that, HQ
   opens an `escalation` item for the user (once per task and gate). The task keeps going back to its
   author meanwhile. What the user can do with the item: ADR 0041 (send back, merge anyway, abandon).

## Consequences

- Gate agents never decide the flow; HQ does, from events, so a crashed or confused gate agent cannot
  merge or skip anything.
- A gate agent that never reports leaves the task in `gates`; the watchdog (P2-13) handles stuck agents.

## Spec sections changed

§1.5 (`gate.started` agent and head; `gateRuns`), §2.5 (the details above), §1.8 (`get_my_task` for gate
agents).
