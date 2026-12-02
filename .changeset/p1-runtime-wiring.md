---
"@kdsah-hq/daemon": minor
"@kdsah-hq/adapters-agent": minor
"@kdsah-hq/shared": minor
---

Real runtime wiring (ADR 0022): the daemon runs real Claude Code and Codex agents in Lite or sbx against
the project's GitHub or GitLab repository — adapter and sandbox per agent, provider accounts resolved
per call with one rate budget per account, sbx sandboxes kept in step with grants — and `doctor` checks
tmux 3.2+, the OS keychain, and treats `gh`/`glab` as optional.
