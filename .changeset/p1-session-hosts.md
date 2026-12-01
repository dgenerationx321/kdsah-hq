---
"@kdsah-hq/adapters-agent": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Session hosts (ADR 0012): tmux on macOS/Linux (HQ's own socket, clean environment, survives a daemon
restart) and node-pty on Windows (agents stop with the daemon; the snapshot says so). Hosts type only
the wake nudge. Server-side `@xterm/headless` mirrors give every agent's terminal its history, served
over the WebSocket with `sub-term` / `unsub-term`.
