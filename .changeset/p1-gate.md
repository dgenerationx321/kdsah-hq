---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/adapters-agent": minor
---

Phase 1 gate (ADR 0023): `PreToolUse` now denies writes under another task's lock (locks derived from
the tasks projection); the fake agent can attempt what HQ must stop; scenario tests P1-I1…I4 prove
impersonation, out-of-scope writes, blocked domains and default-branch pushes are stopped; a runbook and
a test-only gate-run tool prepare the real-account run.
