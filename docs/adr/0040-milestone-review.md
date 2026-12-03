# ADR 0040: Milestone review (approval 4) and the lead's summary

Date: 2026-12-03 · Status: Accepted · Phase plan: docs/plans/phase-2.md (P2-12); OQ-19 (answered)

## Context

§1.9: when the last task of a milestone is merged the user reviews it (approval 4: demo + preview); then
the next milestone starts and the lead restarts with a summary built from events (plan, decisions, open
issues; §1.12 "lead context bloat"). The user accepted OQ-19's default: a lead-only
`submit_milestone_review { milestoneId, markdown }`. Open technical points: when exactly a review is
due, how it is asked for once, how the next milestone waits, and what the summary holds.

## Decision

1. **Due:** an approved, open milestone whose approved tasks are all finished (done or cancelled, at
   least one done), with no draft task and no pending plan change in it (ADR 0036). Each scheduler pass
   checks; HQ records `milestone.ready { milestoneId }` once and messages the lead (woken, or started if
   its session is gone) to write the review with its `lead-milestone-review` skill.
2. **`submit_milestone_review`** (lead only): `{ milestoneId, markdown (≤ 100 000) }`, accepted only once
   the review is due and not waiting or approved. HQ stores `input/review-<M>-<version>.md`, records
   `milestone.review.submitted { milestoneId, version, path, sha256, actionId }` and opens the
   `milestone` item (approval 4; the body is the review, cut at 10 000 characters; the full text is
   `GET /api/projects/:id/milestones/:milestoneId/review`).
3. **Approval 4** (passkey): `approve` (no payload) records `action.resolved` and `milestone.completed`;
   the lead's session is restarted with the summary as its prompt (§1.9), or woken when it cannot be
   restarted here. `deny { comment }` sends the review back; the lead sends the next version (or plans
   the missing work first — new draft tasks make the milestone not due until they are done).
4. **The next milestone waits:** the scheduler assigns a task only when every earlier milestone is
   completed (`currentPosition`: the earliest open milestone); a task whose milestone is unknown (older
   data) is not held. So M2's tasks start after M1's review is approved, as §1.9's flow draws it.
5. **The summary** (pure, from projections, ≤ 6000 characters): each milestone with its status, done and
   open tasks; the last 15 decisions (resolved items other than questions); what waits for the user;
   open issues (blocked tasks, tasks with failed gate rounds); and the next step (plan the next milestone,
   re-propose the team if it needs other roles).
6. **State:** a `milestoneReviews` projection (ready, waiting, sent back, approved; version, path, item).

## Consequences

- All four approvals of §1.9 exist; the milestone loop runs without the user doing anything but decide.
- A lead's context stays small: each milestone starts from facts HQ recorded, not from its memory.

## Spec sections changed

§1.5 (`milestone.ready`, `milestone.review.submitted`, `milestoneReviews`), §1.8
(`submit_milestone_review`), §1.9 (review due, next milestone waits, summary), §2.3 (review route).
