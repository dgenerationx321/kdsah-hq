---
"@kdsah-hq/adapters-git": minor
"@kdsah-hq/adapters-agent": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Agent workspaces (ADR 0014): generated role file (or `.kdsah-hq-role.md` plus a local include line),
an exclude block for every generated file, and git hooks rewritten on every start — pre-push (default
branch, force, deletions, tags, foreign branches), pre-commit (task branch, HQ identity, secret scan)
and commit-msg (`HQ-Task` trailer) — with HQ's commit identity and no commit signing.
