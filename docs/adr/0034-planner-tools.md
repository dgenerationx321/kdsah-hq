# ADR 0034: Planner tools — numbering, milestone removal, replies and priority scope

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-07)

## Context

ADR 0025 defines the draft events and the tool inputs, but leaves technical gaps the handlers must close:

- how HQ knows "the highest number ever drafted or created" in a milestone once drafts are removed (the
  `draftTasks` projection forgets them);
- which tool records `plan.milestone.removed` ("the tool checks it first", but no tool input removes a
  milestone);
- what an accepted draft change replies, so the lead can fix the plan before proposing the team (§1.10.1
  "HQ validation that rejects a bad plan with reasons");
- what `update_task` does with an approved task, and which tasks `set_priority` may list;
- MCP checks only the fields of a tool's input, so rules across fields (refinements) are not checked.

## Decision

1. **Numbering:** a `taskNumbers` projection keeps the highest number per milestone from
   `plan.task.drafted` and `task.created`; it never goes down. The next id is that number + 1, padded to
   two digits (`M2-T07`, then `M2-T100` past 99). Deciding and recording happen in one synchronous step,
   so two calls never get the same id.
2. **Milestone removal:** `create_milestone` takes `remove: true` with a `reason` (and no title, goal or
   acceptance). Only a draft milestone with no draft tasks left can be removed; approved milestones are
   never redrafted or removed by the draft tools.
3. **Replies:** every accepted `create_milestone`, `create_task` or `update_task` replies with what was
   recorded and the plan problems still open (`validatePlan`, at most 30 sentences plus a count). For
   the lead, `read_plan` adds `draft` (draft milestones, draft tasks and the same problems); workers see
   only the approved plan. Approval (`plan.created`) happens only when the plan has no problems — that
   check is P2-08's approval step, using the same `validatePlan`.
4. **Approved tasks:** `update_task` refuses an approved task with the reason; changing one goes through
   the plan-change approval (ADR 0025 §5), built with the team approval (P2-08).
5. **Priority:** `set_priority` lists approved `todo` tasks only (§1.8 "reorders ready tasks"); a draft,
   unknown, started or finished task is refused with the reason, and nothing is recorded.
6. **Input checks:** each planner tool parses its full schema (`parseInput`), so a cross-field rule
   (`update_task`'s remove-or-change, `create_milestone`'s remove rules) comes back as a plain sentence.
7. **Milestone of a task:** `create_task` refuses a milestone that is in neither the draft nor the
   approved plan, or is completed. Plan-wide rules (needs, overlaps, sizes) are reported, not refused,
   so the lead can draft tasks in any order; a draft task whose approved milestone completes later is reported
   by `validatePlan` (`completed-milestone`). The numbering counter is keyed by the id's prefix.

## Consequences

- Removed draft ids never return, even after a restart (the projection replays from the log).
- The lead always sees what blocks its plan without a separate call.

## Spec sections changed

§2.4 (planner tool behaviour).
