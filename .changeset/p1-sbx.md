---
"@kdsah-hq/daemon": minor
"@kdsah-hq/adapters-agent": minor
"@kdsah-hq/shared": minor
---

sbx sandbox adapter (ADR 0019): one Docker Sandbox per agent with a deny-by-default per-sandbox policy of
its allowlist plus HQ, the agent started with `sbx run` and an owner-only env file, secrets piped into
sbx's store, and blocked traffic read into `network.blocked`. Agents in sbx reach HQ at
`host.docker.internal` and run a copy of the hook bridge inside the VM.
