# P2-09 Hiring

Spec: full-project.md §1.9, §1.17; ADR 0035, ADR 0037; OQ-24.
Goal: the approved team becomes agents: hired (names, ids, CLI, tier, sandbox mode, account), started
(provisioning, sign-in as Phase 1), `joinAt` agents when their milestone starts, idle extras retired.
Branch: `feat/p2-hiring`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI.

## Steps

1. `shared`: `settings.json` schema, `approvedTeam` row, `agent.state` reason `retired`.
2. `core`: `approvedTeam` projection; pure `reconcileTeam` (hires, retirements, unsupported roles).
3. `daemon`: `hiringStep` (sandbox mode from settings), supervisor `hireNow` before each scheduler pass,
   AI accounts from the repository.
4. `cli`: `kdsah-hq sandbox sbx|lite`.
5. Tests: core, daemon (supervisor with a fake agent), CLI.
6. ADR 0037, OQ-24, spec, changeset.
