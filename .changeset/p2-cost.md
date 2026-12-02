---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/skills": minor
---

Cost and budgets (ADR 0032): each Stop hook's transcript is read for new usage (only inside the CLI's own
transcript folder, from the stored offset), priced from `prices.json` (shipped, or `~/.kdsah-hq/prices.json`),
and summed per agent, task, day and project; API-mode spend is held to the project's daily and total
budgets — 80 % warns, 100 % pauses the project and stops its agents.
