---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Scheduler (ADR 0027): ready tasks go to free agents of their role automatically — needs done, no locked
path, ordered by milestone, the lead's priority, size and age, within machine, project and account
limits — and the agent is told or started.

The daemon now retries writing `daemon.json` while Windows briefly locks it, instead of failing to start.
