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
- Never invent behaviour the spec does not describe. If a product behaviour is unclear or
  missing (a new feature, approval point or user-visible flow), add it to
  docs/open-questions.md and ask me before building it. A small technical gap (a field shape,
  a missing table, an internal edge case) you decide yourself: write an ADR and continue.
- Motto: build exactly the full project in the spec — advanced, scalable, performant and
  properly functional. No throwaway shortcuts; thin early slices must be extendable.
- If you must deviate from the spec, write an ADR in docs/adr/NNNN-<slug>.md first,
  then update docs/full-project.md in the same PR.

## Current phase

Phase 4 — Launch (Phase 3 gate passed 2026-12-05 by the user: budgets met with 20 simulated agents,
the wizard in Playwright on Ubuntu, Windows and macOS; the hosted-macOS event → UI p95 accepted; the
usability sessions, the real-Mac check, the Phase 2 real run (OQ-17) and Phase 1 real runs 2–8 (OQ-16)
are done before the v1 release — docs/gates/phase-3.md). Phase 4 starts with docs/plans/phase-4.md,
waiting for the user's approval. Do not start work from a later phase.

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

- Follow docs/full-project.md → Part 3 → "3.2 Working method", one task at a time.
- Branch per task (feat/p0-event-store), Conventional Commits, PR per task. Never push to main.
- At the end of a session, write "Stopped at / next step" in the task's plan file.

### Autonomous mode (granted 2026-11-30)

Work non-stop, task after task, without waiting for my OK:

1. Write the task plan in docs/plans/ and commit it with the task (no approval wait).
2. Implement, then run pnpm lint && pnpm typecheck && pnpm test (+ test:scenario).
3. Open the PR, then get an independent review of the diff (a fresh-context reviewer, not
   your own re-read) and fix what it finds.
4. Merge only when CI is green on the three PR jobs (Ubuntu, Windows, bare Linux) and the
   review has nothing blocking. macOS runs by hand (workflow `macos`) at every phase gate and
   before releases (ADR 0013). Delete the branch, mark the plan Done, start the next task.
5. Summarise each merged task in a few lines: what, decisions/ADRs, test results.

Stop and ask me before:

- declaring a phase gate passed (I change "Current phase" above);
- anything that touches real accounts, tokens, secrets, money, npm publishing, the name,
  trademark or licence;
- a product-behaviour gap (see "Source of truth");
- continuing when CI still fails after 2–3 real fix attempts;
- anything destructive or hard to undo.

If I say "ruko" (stop), stop.

## jsm-hq

- reference/jsm-hq (if present) is for reading patterns only. Do not copy its code. If a small
  piece is adapted, keep its MIT notice in THIRD_PARTY_NOTICES.md. Never use its name or branding.

## Commands

pnpm install · pnpm dev · pnpm build · pnpm lint · pnpm typecheck · pnpm test · pnpm test:scenario
