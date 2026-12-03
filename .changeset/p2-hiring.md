---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/cli": minor
---

Hiring (ADR 0037): after approval HQ hires and starts the approved team (the user's names, else HQ's;
the least-loaded account of each CLI), adds `joinAt` agents when their milestone starts, and retires idle
agents a new team no longer needs. Agents run where the user chose with `npx kdsah-hq sandbox sbx|lite`;
until then HQ hires no one and says so.
