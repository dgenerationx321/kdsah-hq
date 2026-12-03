---
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Reads for the UI (ADR 0045): the snapshot carries every projection the screens read; events reach
clients without agent token hashes; older events and the message history are paged; `GET /api/projects`
carries each project's Lobby line and `GET /api/limits` (and the WebSocket `limits` message) the
machine's agent usage; `approval.confirmed` records which passkey confirmed each decision.
