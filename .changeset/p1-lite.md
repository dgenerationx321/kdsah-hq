---
"@kdsah-hq/daemon": minor
"@kdsah-hq/adapters-agent": minor
"@kdsah-hq/shared": minor
---

Lite sandbox (ADR 0018): a per-agent HQ proxy that allows only the agent's live allowlist and logs
refused requests (`network.blocked`), and a git credential helper served by HQ that gives the project's
repo token for its own remote only — no token in the agent's environment or files.
