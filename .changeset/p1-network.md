---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Network allowlists (ADR 0017): layered per-agent allowlist with presets, `network.yaml` (damaged file →
strict), access decisions from the Inbox (one hour, agent, project, deny) with expiry and a sweeper, the
guard checking each agent's effective list, and allowlists in the project snapshot.
