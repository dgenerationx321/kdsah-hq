---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Revert merge item and hold (ADR 0042): a revert PR opens an ordinary merge item; the reverted task is not
assigned again until the revert is merged; declining the revert releases the task and tells the lead.
