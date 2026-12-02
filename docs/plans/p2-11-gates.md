# P2-11 Gates

Spec: full-project.md §1.8, §1.9, §1.10 (gate roles), §1.12 (rounds), §2.5 (gate pipeline); ADR 0030; OQ-22.
Goal: after green checks, the project's gate agents (QA, Security, Reviewer) review each PR in parallel and
report; any fail goes back to the author with findings; past the round limit the lead, then the user, is
told; all pass opens the merge item.
Branch: `feat/p2-gates`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Design (ADR 0030)

- `shared`: `gate.started` gains `agentId`, `headSha`; `GateRunRow`/`GateRunsState`; `GATE_OF_ROLE`.
- `core/projections/gate-runs.ts`; `core/flow/gate-pipeline.ts` (`requiredGates`, `planGates`,
  `evaluateReport`), pure.
- Daemon: `submit_gate_report` tool; `get_my_task` returns a gate agent's open runs; the supervisor
  dispatches (wake or start) and advances to ready-to-merge.
- Gate skills list HQ's real refusals.

## Tests

- Pipeline: required gates from the team; dispatch once per gate and head; idle agent first; all passed →
  ready; a newer head dispatches again.
- Reports: only the run's agent at the current head; `can_block`/`block_on` rules; fail → author message
  with findings; round limit → lead, then one escalation item.
- Flow: a PR goes checks → gates → (fake gate agent reports) → merge item; a fail sends it back.
