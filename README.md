# KDSah-HQ

An open-source, local-first headquarters for AI agent teams. Hand it a PRD and a repo; an AI lead
proposes a team, agents build the product through pull requests, and you watch and approve from a
game-like office. Status: Phase 0 (foundations) — not usable with real agents yet.

Spec: [docs/full-project.md](docs/full-project.md) · Plans: [docs/plans/](docs/plans/) · Decisions:
[docs/adr/](docs/adr/)

## Development

Requires Node 22.12+, git, and pnpm 12 (`corepack enable`).

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test   # typecheck also builds dist/
pnpm test:scenario                          # real processes; needs dist/ (pnpm build)
pnpm build
```

`pnpm test:scenario` includes the **Phase 0 gate** (`tests/scenario/gate.test.ts`): a scripted fake
agent takes a task to a merged PR on a local bare git remote while a real daemon process is hard-killed
at three different points, and every run must resume correctly.

Packages: `shared` (types, zod schemas, ports), `core` (pure event store, projections, flow and
recovery), `daemon` (HTTP/WS API, Team MCP, hooks, SQLite, supervisor), `cli` (`kdsah-hq`),
`adapters-git`, `adapters-agent` (the fake agent lives under their `testing` exports).

Licence: Apache-2.0.
