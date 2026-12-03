# ADR 0035: Team proposal and approval 2

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-08)

## Context

§1.9: the lead plans, calls `propose_team`, HQ validates (roles, machine, accounts, budget), and the user
approves team + plan together — Approve, Edit (count, CLI, model, names, remove a role) or Send back with
a comment. Copilot asks at every plan or team change; Autopilot approves inside the user's limits and only
notifies. ADR 0025/0026/0034 built the draft plan and both validations. Open technical points: how the
proposal relates to the draft, what keeps the approved plan identical to the one shown, the edit payload,
where names go, how Autopilot's limits are read, and how the proposal is found again at approval.

## Decision

1. **The proposal carries the draft.** `propose_team` is refused while another proposal waits, while
   `validatePlan` reports problems (each problem listed), or while `validateTeam` reports problems. Then
   HQ records `team.proposed` and opens a `team` item (`ref: proposal:<id>`) whose body lists the
   milestones and tasks to approve first, then the team, the lead's reason and the validation notes. The
   body is never cut: a proposal longer than 10 000 characters is refused (approve fewer milestones now),
   and `reason` (≤ 2000) and each `why` (≤ 300) are capped. A role listed twice, or a `type` that
   contradicts the role file, is refused.
   A plan change with the same team (the next milestone's tasks) is sent the same way.
2. **Frozen while waiting.** While a proposal is open, `create_milestone`, `create_task` and
   `update_task` are refused, so the passkey approval (ADR 0011, bound to the item and payload) covers
   exactly the plan shown. A send-back unfreezes it.
3. **Decisions** (`POST /api/projects/:id/actions/:actionId`, passkey as every approval):
   - `approve` (no payload): re-checks the plan (problems now → refused, send it back), then records
     `action.resolved`, `team.approved`, `plan.created` (the draft milestones, if any) and one
     `task.created` per draft task — each leaves the draft — and messages the lead.
   - `edit` (`{ agents: [{ role, count, cli, modelTier?, names? }] }`): only roles the lead proposed;
     a role left out is removed; `names` gives one name per agent. The edited team is validated again
     (a role the plan needs cannot be removed). `team.approved` gains optional `names` per line and
     `edited: true`; hiring (P2-09) uses the names.
   - `deny` = send back (`{ comment }`, required): `action.resolved` (denied) and a decision message to
     the lead with the comment; the lead is woken.
   - Each decision is decided once before the passkey confirmation is spent (a refused edit never uses
     it up) and again after it, on the state at that moment. Name clashes with existing agents are
     settled at hiring (P2-09).
4. **Autopilot** approves at once only when every limit holds: mode `autopilot`, `maxAgents` set and the
   whole team with the lead fits, no custom roles, every on-demand role in `allowedOnDemandRoles`, and
   today's API spend under `dailyBudgetUsd` (when set). A role's type comes from its role file, never
   from the proposal (`pm` is on-demand however the lead labels it). The estimate (low/medium/high) is
   shown to the user but is not compared with the budget in money. It records the same events with `by: autopilot`;
   the resolved item is the notice (a Notifier delivers it once one is wired; the Inbox shows it in
   Phase 3). Anything else waits, as in Copilot.
5. **State:** a `teamProposals` projection keeps each proposal and its fate (open, approved, sent back).
   The machine's agent limit comes from the supervisor (§1.17 suggestion by default) and is machine-wide
   (other projects' agents are not subtracted; the scheduler enforces the live limit); account limits are
   not known yet and are not checked.
6. **Not here:** hiring from `team.approved` (P2-09); changing an approved `todo` task through a plan
   change (ADR 0025 §5) is its own follow-up task (P2-08b), since it needs a revision event and a hold on
   the task while the change waits.

## Consequences

- The plan the user approves is exactly what HQ validated and showed.
- Every proposal, approval, edit and send-back is in the log; a sent-back proposal stays visible.

## Spec sections changed

§1.5 (`teamProposals`, `team.approved` names), §1.9 (proposal carries the plan; frozen while waiting;
approval records the plan).
