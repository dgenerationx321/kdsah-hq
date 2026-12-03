---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/skills": patch
---

Planner tools (ADR 0034): the lead drafts milestones and tasks with `create_milestone`, `create_task` and
`update_task` over Team MCP; HQ numbers tasks without ever reusing an id, refuses bad calls with a plain
reason, and replies with the plan problems still open. `read_plan` shows the lead its draft, and
`set_priority` orders approved tasks that have not started.
