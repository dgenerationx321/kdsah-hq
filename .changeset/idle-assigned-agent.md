---
"@kdsah-hq/daemon": patch
---

An assigned agent left idle (its wake nudge reached a session that was ending) is reached again after
30 s, so a task never stays assigned to an agent that is not working on it (ADR 0047).
