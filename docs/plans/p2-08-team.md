# P2-08 Team proposal and approval 2

Spec: full-project.md §1.8, §1.9, §2.3, §2.4; ADR 0025, 0026, 0034, 0035.
Goal: the lead's `propose_team` (with its draft plan) is validated and becomes the team item; the user
approves, edits or sends it back with the passkey; Autopilot approves inside the user's limits.
Branch: `feat/p2-team`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Steps

1. `shared`: `ProposedAgentSchema`, edit and send-back payloads, `team.approved` names, `TeamProposalRow`.
2. `core`: `teamProposals` projection; `team-approval.ts` (propose, approve/edit, send back,
   `autopilotAllows`); the planner refuses draft edits while a proposal waits.
3. `daemon`: `propose_team` tool; team decisions in the actions route; the machine limit from the
   supervisor; the lead is woken.
4. Tests: core (team approval), daemon over Team MCP and the passkey route.
5. ADR 0035, spec, lead-team-proposal skill, changeset.

## Not in this task

- Hiring from `team.approved` (P2-09).
- Plan change for approved `todo` tasks (P2-08b).
