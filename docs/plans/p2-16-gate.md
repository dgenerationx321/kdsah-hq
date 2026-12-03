# P2-16 Gate (part 1: the flow that does not wait for OQ-18/OQ-19)

Spec: full-project.md §1.9, Part 3 Phase 2 gate; phase-2.md P2-16; OQ-17, OQ-18, OQ-19.
Goal: the Phase 2 flow proven end to end with fake agents in real processes, in Copilot and Autopilot,
with the approval kinds and counts asserted; the sample PRD in `benchmarks/`.
Branch: `feat/p2-gate-flow`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Built here

1. `benchmarks/ecommerce/PRD.md` (the sample PRD).
2. `createPhase2World` (daemon testing): a real daemon, fake agents per role, a local bare remote, the
   user's passkey; the lead is hired by the world until the spec flow (P2-06) does it.
3. Fake runner: `${review.prNumber}` so one QA script reviews any PR.
4. Scenario `tests/scenario/phase2-flow.test.ts`: lead plans (`create_milestone`, `create_task`) and
   proposes the team → team item (approved by the user in Copilot, by Autopilot inside its limits) →
   hiring → two tasks built, checked, QA-gated and merged with one merge approval each; asserts the
   approvals: Copilot 1 team + 2 merges and nothing else; Autopilot 0 user team approvals + 2 merges.

## Waits for answers (part 2)

- Upload and spec approval (P2-06, OQ-18/OQ-19) at the start; milestone review (P2-12, OQ-19) at the
  end of each milestone, then milestone 2; the runbook for the real run (OQ-17).
