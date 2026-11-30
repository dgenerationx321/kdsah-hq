---
"@kdsah-hq/adapters-git": minor
"@kdsah-hq/shared": minor
---

Add the test-only `LocalBareGitProvider` (PRs over a local bare repo: open, list with new-push
detection, merge, revert) and bare-remote fixtures under `@kdsah-hq/adapters-git/testing`. Port unions
gain test-only `local` and `fake` members (ADR 0001).
