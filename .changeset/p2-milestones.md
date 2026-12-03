---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Milestone review (ADR 0040): when every task of a milestone is finished HQ asks the lead for its review
(`submit_milestone_review`); approve it (approval 4) or send it back. Approval completes the milestone,
lets the next milestone's tasks start, and restarts the lead with a summary built from events.
