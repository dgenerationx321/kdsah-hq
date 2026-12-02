---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/skills": minor
"@kdsah-hq/adapters-agent": minor
"@kdsah-hq/adapters-git": minor
---

Skill delivery (ADR 0028): every agent gets its resolved skills (base, role, stack, user custom; at most
about 12) copied into its workspace, third-party skills pinned and hash-verified from a shared cache,
and the stack's versions and notes and a `knowledge/` summary in its role file.
