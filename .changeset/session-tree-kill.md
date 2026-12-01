---
"@kdsah-hq/adapters-agent": patch
---

Killing an agent session ends every process the agent started (process group on POSIX, `taskkill /T`
on Windows), not only the agent itself.
