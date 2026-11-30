---
"@kdsah-hq/daemon": minor
---

Prove the Phase 0 gate with real processes (`tests/scenario/gate.test.ts`): a fake agent takes a task to
a merged PR on a local bare remote while the daemon is hard-killed at three points. Agent sessions can
receive explicit extra environment (`AgentRuntime.sessionEnv`).
