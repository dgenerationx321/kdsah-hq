---
"@kdsah-hq/daemon": patch
"@kdsah-hq/adapters-agent": patch
---

Phase 2 flow scenario (P2-16, part 1): fake agents plan, are hired from the approved team, build, pass
HQ checks and the QA gate, and merge with one approval each, in Copilot and Autopilot; the fake agent
can review any PR (`${review.prNumber}`); the sample PRD is in `benchmarks/ecommerce/`.
