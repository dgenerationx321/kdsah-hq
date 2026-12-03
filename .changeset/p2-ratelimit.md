---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
---

Rate limits and revert (ADR 0033): a rate limit reported in a Notification or Stop hook (or the turn's
output) pauses the agent and its account's other agents until the reset, then they resume by themselves
— no task is failed; and `POST /api/projects/:id/tasks/:taskId/revert` opens a revert PR for a done task
and puts it back to todo.
