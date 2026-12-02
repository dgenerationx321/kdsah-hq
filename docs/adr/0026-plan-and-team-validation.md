# ADR 0026: Plan and team validation rules

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-04)

## Context

§1.10.1 says HQ rejects a bad plan with reasons (cycles, oversized tasks, overlapping files, unknown
roles) so the lead fixes it, and §1.9 says a team proposal is validated against the role catalog, machine
and account limits and the budget before the user sees it. Neither section fixes the exact rules, how two
path patterns "overlap", or what "progress" weighs.

## Decision

1. **Plan** (`core/plan/validate-plan.ts`, pure), over the draft and the approved plan: a draft task's
   milestone must exist; every need must exist, must not be a cancelled task (it would never be done) and
   must not sit in a later milestone; no cycles (reported once, with the path); an L task needs
   `sizeReason` ("Task M2-T07 has size L; split it or add a reason", §2.4's sentence); two tasks that can
   run at once (neither needs the other, directly or through others) must not change the same paths —
   compared over `files ∪ shared`, since agents may write both — unless both list that path in `shared`
   (the locks then run them one after the other); every overlapping pair is checked, so a shared pair
   never hides another; a draft must not overlap an approved task that is not finished and that it does
   not need; the earliest draft milestone must have tasks.
2. **Overlap** errs on the side of "yes": literal paths overlap when equal; a literal and a glob when the
   glob matches it; two globs when one's fixed part contains the other's — except when both end in
   different fixed extensions (`**/*.css`, `**/*.ts`). Case is ignored, as on Windows and macOS and as
   the file guard does there. A missed overlap lets two agents edit one file; a false one only asks the
   lead to add a need or a `shared` entry.
3. **Team** (`core/plan/validate-team.ts`, pure): the lead is never proposed (always on the team); every
   role the plan needs is on the team; the whole team, the lead included, fits the machine's agent limit
   (gates, on-demand roles and later joiners count: the limit caps the team, §1.9); per CLI, the
   connected accounts' limits (the lead counts against its own CLI); `parallelMax` ≤ the agents whose
   role owns tasks in the plan, and ≤ the machine's limit; `joinAt` names a plan milestone; one token
   level per estimated milestone. Roles outside the catalog are flagged as custom, not refused; budget
   and estimate notes go on the user's card and never block.
4. **Progress** (§1.9) uses the existing size weights (`SIZE_WEIGHT`: S 1, M 2, L 3): done weight ÷
   weight of all tasks not cancelled; feature progress = passing acceptance ÷ total, clamped to 0…1.

## Consequences

- The lead's skills quote these sentences; a test keeps them in step (P2-02).
- A need on a reverted task is accepted: a reverted task goes back to `todo` (§2.1) and will be done again;
  only cancelled tasks never finish.
- Budget is not a hard gate at proposal time (prices are per model and the estimate is coarse); budgets
  stop work at 80/100 % while running (P2-15).

## Spec sections changed

None: §1.9 and §1.10.1 are implemented as written; the rules above are their detail.
