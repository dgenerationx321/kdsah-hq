---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
---

Add projections for tasks, agents and pull requests that enforce the §2.1 state machines at append
time, write through to the project.db tables in the same transaction, snapshot every 500 events and
rebuild from snapshot plus tail. A denied merge now returns a task to in progress (ADR 0003).
