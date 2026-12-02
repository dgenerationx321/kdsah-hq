---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/skills": minor
"@kdsah-hq/adapters-agent": minor
---

Gate pipeline (ADR 0030): after green checks the team's QA, Security and Reviewer agents review each PR in
parallel and report with `submit_gate_report`, checked against their role files' blocking rules; a fail
goes back to the author with the findings, past the round limit the lead and then the user are told, and
once every gate passes the merge item opens.
