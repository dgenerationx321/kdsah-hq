# P2-16 Gate (part 1: the flow that does not wait for OQ-18/OQ-19)

Spec: full-project.md §1.9, Part 3 Phase 2 gate; phase-2.md P2-16; OQ-17, OQ-18, OQ-19.
Goal: the Phase 2 flow proven end to end with fake agents in real processes, in Copilot and Autopilot,
with the approval kinds and counts asserted; the sample PRD in `benchmarks/`.
Branch: `feat/p2-gate-flow`
Status: Done (part 1 PR #54, part 2 PR #61, merged 2026-12-03)
Stopped at / next step: every Phase 2 task is merged; declaring the Phase 2 gate is the user's decision (docs/gates/phase-2.md). The real-agent run follows the Phase 3 Inbox (OQ-17).

## Built here

1. `benchmarks/ecommerce/PRD.md` (the sample PRD).
2. `createPhase2World` (daemon testing): a real daemon, fake agents per role, a local bare remote, the
   user's passkey; the lead is hired by the world until the spec flow (P2-06) does it.
3. Fake runner: `${review.prNumber}` so one QA script reviews any PR.
4. Scenario `tests/scenario/phase2-flow.test.ts`: lead plans (`create_milestone`, `create_task`) and
   proposes the team → team item (approved by the user in Copilot, by Autopilot inside its limits) →
   hiring → two tasks built inside their declared files (no guard denial), through the checks stage
   (pass-through in this world) and the QA gate, merged with one merge approval each (both files on the
   default branch); asserts the approvals: Copilot 1 team + 2 merges and nothing else; Autopilot 0 user
   team approvals + 2 merges; Autopilot outside its limits waits for the user.
5. The fake runner treats a PreToolUse denial of a Write as a real CLI does (not written; the script
   fails) and fills `${task.*}` in write paths.

## Waits for answers (part 2)

- A QA fail round (fail, fix, pass, then the merge item) and the real checks runner with a configured
  check, alongside the milestone flow.
- The sample PRD lists three milestones; the gate runs the first two.

- Upload and spec approval (P2-06, OQ-18/OQ-19) at the start; milestone review (P2-12, OQ-19) at the
  end of each milestone, then milestone 2; the runbook for the real run (OQ-17).

## Part 2 (built)

- `tests/scenario/phase2-gate.test.ts`: the sample PRD uploaded → HQ hires the lead → spec approval →
  team + plan → build, checks, QA, merge → milestone review → M2 planned and approved → merge → review, in
  Copilot and Autopilot, asserting exactly the four approval points and who approved each.
- The world chooses the fake lead's script from the project's state; the test starts the lead where a
  real lead reacts to its messages.
- `docs/gates/phase-2.md`: the gate record and the runbook for the real run (after the Phase 3 Inbox).
