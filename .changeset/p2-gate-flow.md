---
"@kdsah-hq/daemon": patch
"@kdsah-hq/adapters-agent": patch
---

Phase 2 flow scenario (P2-16, part 1): fake agents plan, are hired from the approved team, build inside
their files, pass the checks stage and the QA gate, and merge with one approval each, in Copilot and
Autopilot (and Autopilot outside its limits waits). The fake agent obeys a PreToolUse denial of a write
and can review any PR (`${review.prNumber}`). A sample PRD is in `benchmarks/ecommerce/` for the later
real run.
