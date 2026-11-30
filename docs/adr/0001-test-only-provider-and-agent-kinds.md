# ADR 0001: Test-only `local` git provider and `fake` agent kinds

Date: 2026-12-01 · Status: Accepted · Phase plan: docs/plans/phase-0.md (OQ-3) · Plan:
docs/plans/p0-08-local-git.md

## Context

The Phase 0 gate needs a git provider over a local bare repository and an agent driven by a script
(§1.21, §2.8 "local bare git remote", "fake-agent adapter"). §1.11 types `GitProvider.kind` as
`"github" | "gitlab"` and §1.6 types `AgentAdapter.id` as `"claude-code" | "codex"`, so neither test
double has a value it can honestly use.

## Decision

- At the **port** level only: `GitProvider.kind` is `GitProviderKind | "local"` and `AgentAdapter.id` is
  `AgentCli | "fake"`.
- Configuration and stored data keep the spec values: `project.json` provider, events, `team.yaml`
  and the agents projection still allow only `github | gitlab` and `claude-code | codex`. A test kind
  therefore cannot be configured, persisted or shown in the UI.
- Both doubles are exported only from `testing` subpaths (`@kdsah-hq/adapters-git/testing`,
  `@kdsah-hq/adapters-agent/testing`) and are never wired by `daemon/main.ts`.

## Consequences

- Scenario tests exercise the real provider/adapter contracts without network or AI accounts.
- Code that switches on `kind` / `id` must handle the extra member (TypeScript enforces it).

## Spec sections changed

- §1.6 and §1.11: note that the port unions include the test-only members.
