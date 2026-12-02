---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
---

HQ checks runner (ADR 0029): each PR head is checked out in HQ's own clone and the project's lint,
typecheck, test and build run there (from `project.json`, else `package.json` scripts, after the
lockfile's frozen install), bounded in time and output, with no secrets in their environment; a red run
sends the task back to its author with the end of the output.
