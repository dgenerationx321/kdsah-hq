---
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Add the daemon lifecycle: one instance per machine (atomic lock), `daemon.json`, 127.0.0.1-only HTTP
with token auth and a Host header check, graceful shutdown route, global.db, and JSON-line logs with
daily rotation and two-layer secret redaction.
