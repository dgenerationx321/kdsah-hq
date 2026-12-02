# P1-16 Gate scenarios P1-I1…I4, real-account runbook

Spec: full-project.md §1.6, §1.7, §1.8, §1.9 (locks), §1.11, §1.21 (Phase 1 gate); phase-1.md §1;
ADR 0023.
Goal: the automated half of the Phase 1 gate in CI, and a runbook plus tooling for the eight real runs
that wait for the user.
Branch: `feat/p1-gate`
Status: Done (merged in PR #34)
Stopped at / next step: merged; the real-account gate run (docs/runbooks/phase-1-gate.md) waits for the user.

## Design (ADR 0023)

- `core/guards/locks.ts`: locks held by other agents' tasks, from the tasks projection; `PreToolUse`
  uses it.
- Fake agent: `try_tool`, `mcp_try`, `hook_as`, `connect`, `push_forbidden` (`fake/attempts.ts`,
  `fake/errors.ts`; the runner stays near 300 lines).
- `daemon/testing/phase1-world.ts` and `tests/scenario/phase1-gate.test.ts` (P1-I1…I4).
- `daemon/testing/gate-run.ts` (`seed`, `evidence`) and `docs/runbooks/phase-1-gate.md` (eight runs,
  sbx `deny-all` check by hand, Claude trust check on Windows, macOS workflow, sign-off).

## Tests

- Unit: locks (holding states, own task excluded, shared patterns); fake script schema for the new
  steps; gate-run seed / refusal while the daemon runs / evidence.
- Scenario: P1-I1 impersonation, P1-I2 file scope + lock + lead, P1-I3 proxy + guard + grant + expiry,
  P1-I4 default-branch and force pushes (hook and guard).
