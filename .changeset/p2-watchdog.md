---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/cli": minor
---

Watchdog, sleep detection and emergency stop (ADR 0031): silent working agents are nudged, restarted with
the resume prompt, then escalated to the lead and the user; offline agents with work are restarted, then
escalated with their task back in the queue; a wake from sleep runs every project's recovery pass; and
`kdsah-hq emergency-stop [project]` (or the API) pauses and stops every agent at once.
