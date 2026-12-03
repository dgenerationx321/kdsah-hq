---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/skills": patch
---

Team proposal and approval 2 (ADR 0035): the lead's `propose_team` carries its draft plan, is checked
against the plan and team rules, and opens the team item; the user approves, edits (count, CLI, model,
names, remove a role) or sends it back with a comment, and approval records the team and the plan.
Autopilot approves inside the user's limits. The draft cannot change while a proposal waits.
