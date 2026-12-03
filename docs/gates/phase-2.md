# Phase 2 gate — record

Gate (full-project.md Part 3, Phase 2): a sample e-commerce PRD goes from upload to two merged milestones
with exactly the four approval points, in both Copilot and Autopilot.

**Status: passed 2026-12-03 (declared by the user).** The automated half passed in Copilot and Autopilot
(CI on PR #61; macOS run 47159140067 on master passed, ADR 0013). The real-agent run waits for the Phase 3 Inbox (OQ-17:
the automated gate closes Phase 2, the real run happens once the Inbox lands, alongside the deferred
Phase 1 runs, OQ-16).

## Automated (fake agents in real processes, a real daemon, a local bare remote, the user's passkey)

| Item                                                                                                                                                                                                                                    | Evidence                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Copilot: upload the sample PRD → spec (1) → team + plan (2) → merge (3) → milestone review (4) → M2 plan (2) → merge (3) → review (4); exactly those items, all approved by the user; both files on the default branch; no guard denial | `tests/scenario/phase2-gate.test.ts` (Copilot)                    |
| Autopilot: the same flow; the team + plan items are approved by Autopilot inside its limits, every other item by the user                                                                                                               | `tests/scenario/phase2-gate.test.ts` (Autopilot)                  |
| Autopilot outside its limits waits for the user; QA gate passes; one merge item per task                                                                                                                                                | `tests/scenario/phase2-flow.test.ts`                              |
| Sample PRD                                                                                                                                                                                                                              | `benchmarks/ecommerce/PRD.md` (the fake team builds placeholders) |

How the scenario drives it: HQ itself reaches the lead after every decision (a live idle lead is
nudged; one whose session ended is started), so no step is done by the test; the fake lead picks its
script from the project's state, while the test asserts HQ's decision message to it (with the answers
file) and the order of the approvals. What fake agents cannot show — real planning quality, real code —
is for the real run below.

## Real run (after the Phase 3 Inbox, OQ-17) — runbook

1. `npx kdsah-hq sandbox lite` (or `sbx` on a machine that runs Docker Sandboxes); add a passkey.
2. Register a fresh repository with `npx kdsah-hq` in its folder; connect a Claude (and, for the Codex
   variant, an OpenAI) account; protect the default branch.
3. Upload `benchmarks/ecommerce/PRD.md` (`POST /api/projects/:id/prd`, or the Inbox once it exists).
4. Approve the spec (answer its questions), then team + plan; watch hiring, checks and gates.
5. Approve each merge item; approve the milestone 1 review; approve the milestone 2 plan and its merges
   and review. Count the approvals: one spec, one team + plan per milestone, one merge per task, one review
   per milestone — nothing else.
6. Repeat in Autopilot (`project.json` `mode: autopilot`, `limits.maxAgents` above the team size): the team
   items resolve by themselves; everything else still asks.
7. Record the PR links, the event log (`GET /api/projects/:id/snapshot`) and any bug found, as for Phase 1.
