# KDSah-HQ — instructions for Claude Code

KDSah-HQ is an open-source, local-first headquarters for AI agent teams: a user gives a PRD
and a repo, an AI lead proposes a team, and agents build the product through PRs/MRs while the
user watches a game-like office and approves at four points.

## Source of truth

- docs/full-project.md is the full spec:
  - Part 1 = HLD (architecture and decisions)
  - Part 2 = LLD (contracts, schemas, algorithms)
  - Part 3 = Build guide (how we work, phase prompts, definition of done)
- Authority: Part 1 (HLD) > Part 2 (LLD) > existing code.
- Never invent behaviour the spec does not describe. If something is unclear or missing,
  add it to docs/open-questions.md and ask me before building it.
- If you must deviate from the spec, write an ADR in docs/adr/NNNN-<slug>.md first,
  then update docs/full-project.md in the same PR.

## Current phase

Phase 0 — Foundations. Do not start work from a later phase.

## Architecture rules (non-negotiable)

- packages/core is pure: no fs, network, child processes or timers except through
  interfaces from packages/shared. Adapters are injected by packages/daemon.
- Every state change is an event appended to the event store; state tables are projections.
- Validate every boundary with zod: MCP tool inputs, hook payloads, HTTP bodies, config files.
- Enforce permissions in code (MCP ACL table, PreToolUse checks, git hooks), never only in prompts.
- Agent identity comes from the agent's own token, never from a header.
- The daemon binds to 127.0.0.1. Secrets never appear in logs, files under the repo,
  agent environments or the UI; only SecretStore holds them.
- Keep the seams from the HLD: AgentAdapter, SandboxAdapter, SessionHost, GitProvider,
  Notifier, SecretStore, storage adapter.

## Code standards

- TypeScript strict, ESM, no `any` (use `unknown` + narrowing). Named exports.
- Small modules; split a file when it passes ~300 lines or mixes responsibilities.
- Errors: throw HqError with code, plain message and optional fix. Logging: pino, redacted.
- New dependency: say why in the plan; licence must be MIT, Apache-2.0, BSD or ISC; pin it.
- UI: tokens only, light + dark, reduced motion, Hindi + English strings, keyboard access.
  No purple gradients, glow/glassmorphism, sparkle icons or emoji in UI.

## Testing

- Core logic gets unit tests first. Flows get fake-agent scenario tests.
- Unit tests never touch the network or real AI accounts.
- Before saying a task is done run: pnpm lint && pnpm typecheck && pnpm test (and
  pnpm test:scenario when flows changed). Never skip, weaken or delete a test to make it pass.

## Workflow

- One task per session. Follow docs/full-project.md → Part 3 → "3.2 Working method".
- Plan first in docs/plans/, wait for my OK, then implement.
- Branch per task (feat/p0-event-store), Conventional Commits, PR per task. Never push to main.
- At the end of a session, write "Stopped at / next step" in the task's plan file.

## jsm-hq

- reference/jsm-hq (if present) is for reading patterns only. Do not copy its code. If a small
  piece is adapted, keep its MIT notice in THIRD_PARTY_NOTICES.md. Never use its name or branding.

## Commands

pnpm install · pnpm dev · pnpm build · pnpm lint · pnpm typecheck · pnpm test · pnpm test:scenario
