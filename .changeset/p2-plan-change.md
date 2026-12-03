---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/skills": patch
---

Plan change for approved tasks (ADR 0036): `update_task` on an approved task that has not started drafts
a change or a cancellation; the scheduler holds the task while it waits, validation checks the plan as if
it applied, and the next approved proposal records `task.revised` or cancels the task.
