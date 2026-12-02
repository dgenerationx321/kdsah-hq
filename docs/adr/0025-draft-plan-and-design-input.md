# ADR 0025: The lead's draft plan as events; PRD or full design as input

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-01)

## Context

§1.9: the lead plans milestones and tasks, proposes a team, and the user approves team + plan together
(approval 2) — and may edit or send the plan back. §1.8 gives the lead `create_milestone`, `create_task`
and `update_task`, but §1.5 has only `plan.created` and `task.created`, which describe an approved plan:
recording tasks straight away would let the scheduler see an unapproved plan, and a sent-back plan could
not be undone. Keeping the draft in memory would lose it on a restart. §2.4 does not define
`create_milestone` or `update_task`.

The user also decided (2026-12-03) that the lead accepts any depth of input — a PRD, or a full project
document with HLD and LLD — and that the lead is a senior expert in whatever the project is.

## Decision

1. **Draft events** (§1.5 additions): `plan.milestone.drafted` (drafting it again replaces it — that is
   how a milestone is revised; ids already approved are refused by the tool), `plan.milestone.removed`
   (only once none of its draft tasks are left), `plan.task.drafted`, `plan.task.revised` (only the
   fields given change, with a reason; at least one) and `plan.task.removed`. **Numbering:** HQ numbers a
   task `M<n>-T<nn>` — one more than the highest number ever drafted or created in that milestone, never
   reused, so a removed task's id never comes back and a stale `needs` cannot point at an unrelated task.
   A task moves to another milestone by removal and a new draft (a new id). Two projections hold the
   draft (`draftMilestones`, `draftTasks`); nothing in a draft is scheduled. On approval HQ records
   `plan.created` and one `task.created` per task, and each approved part leaves the draft; a sent-back
   plan stays a draft the lead keeps editing.
2. **Tool inputs** (§2.4 additions): `create_milestone { milestoneId, title, goal, acceptance }`;
   `update_task { taskId, reason, remove?, …any create_task field except milestoneId }` — either a
   removal or at least one change, never both; `create_task` gains `implements` (the HLD/LLD sections a
   task implements, when a design was given) and `sizeReason` (why an L task is not split, §2.4).
   `task.created` carries `implements` and `sizeReason`, and `plan.created` each milestone's `goal`
   (optional, so older events stay valid). The tools and the events share one set of field schemas
   (`plan-fields.ts`), so an input the tool accepts is never refused later by its event, and every
   refusal is a plain sentence. They also add upper limits §2.4 leaves open, so no single call can flood
   the log: a task body of at most 8000 characters (link the spec instead), at most 200 `files` and 100
   `shared` paths (use globs), at most 50 acceptance criteria of at most 500 characters each.
3. **Input depth** (§1.9): the lead classifies its input (PRD only · PRD + HLD · full HLD + LLD). With a
   design, the design is the source of truth — the lead does not re-design it, maps it to milestones,
   asks only about real gaps or contradictions, and its tasks name the sections they implement. With a
   PRD only, the lead designs the architecture and the key contracts in the spec. The lead's skills
   (P2-02) make it plan as a senior expert of the project's domain.
4. **Config** (P2-01): skill frontmatter, `skills-lock.json` (commit SHA + content hash + trust tier +
   listed scripts), stack registry entries, `prices.json` (per-model rates per million tokens) and
   Autopilot limits in `project.json` (`maxAgents`, `allowedOnDemandRoles`, `projectBudgetUsd`). An unset
   `maxAgents` means Autopilot auto-approves no team change: every team change waits for the user, as
   anything outside the limits does (§1.9).
5. **Re-planning approved work** (later tasks, recorded here so the draft stays the one path): changing
   an approved task that is still `todo` goes through the same plan-change approval as the draft (Copilot
   asks, Autopilot within limits) and is recorded as `task.revised` (P2-07/P2-08); dropping one is
   `task.status → cancelled`, which §2.1 already allows. Tasks already started are changed only by their
   author's PR and the gates.

## Consequences

- The plan the user approves is exactly the draft HQ validated; edits at approval become revision events
  before `plan.created`.
- A project's history shows how the plan evolved (drafts, revisions, removals) before it was approved.

## Spec sections changed

§1.5 (draft events), §1.9 (input depth), §2.4 (`create_milestone`, `update_task`, `implements`,
`sizeReason`), §2.6 (`project.json` limits).
