---
"@kdsah-hq/adapters-git": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/daemon": minor
---

GitHub provider (ADR 0020): HQ's own REST + GraphQL client with ETag-conditional polling, a rate budget
shared by all projects (with a reserve for the user's actions), plain-word errors, and the full
`GitProvider` — access check, branch protection, PRs, reviews, checks, merge commits naming the expected
head, and revert.
