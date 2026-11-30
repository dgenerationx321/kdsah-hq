---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/adapters-git": minor
---

Add PR reconciliation with the git provider, the Phase 0 gate flow (pass-through checks to a merge
Inbox item), merge approve/deny (`POST /api/projects/:id/actions/:actionId`), an actions projection,
the agent supervisor (token rotation on every start, PR polling) and recovery on daemon start
(ADR 0006).
