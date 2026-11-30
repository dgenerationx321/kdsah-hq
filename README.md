# KDSah-HQ

An open-source, local-first headquarters for AI agent teams. Hand it a PRD and a repo; an AI lead
proposes a team, agents build the product through pull requests, and you watch and approve from a
game-like office. Status: Phase 0 (foundations), not usable yet.

Spec: [docs/full-project.md](docs/full-project.md).

## Development

Requires Node 22.12+ and pnpm 12 (`corepack enable`).

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test
pnpm test:scenario
pnpm build
```

Licence: Apache-2.0.
