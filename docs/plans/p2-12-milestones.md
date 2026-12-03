# P2-12 Milestones (approval 4)

Spec: full-project.md §1.8, §1.9, §1.12; ADR 0036, 0039, 0040; OQ-19 (answered).
Goal: a finished milestone is reviewed by the user (approval 4) from the lead's review; approval completes
it, the next milestone's tasks may start, and the lead restarts with a summary built from events.
Branch: `feat/p2-milestones`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Steps

1. `shared`: `milestone.ready`, `milestone.review.submitted`, `submitMilestoneReview`, `MilestoneReviewRow`;
   ACL row.
2. `core`: `milestoneReviews` projection; `milestonesDue`, `currentPosition` (scheduler hold), `leadSummary`.
3. `daemon`: each scheduler pass asks the lead for due reviews; `submit_milestone_review`; milestone
   decisions (approve restarts the lead with the summary); review route.
4. Tests: core (due, position, summary, scheduler hold), daemon (review flow over Team MCP + passkey).
5. ADR 0040, spec, changeset.
