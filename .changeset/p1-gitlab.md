---
"@kdsah-hq/adapters-git": minor
---

GitLab provider (ADR 0021): HQ's own REST client for gitlab.com and self-hosted instances (also under a
path prefix) with ETag polling, the shared rate budget and reserve, and the full `GitProvider` — access
by role, branch protection (no direct or force push), merge requests, approvals and reviewer states,
head pipeline as the check, merges naming the checked head, and revert.
