# Phase 1 gate — record

Gate (docs/plans/phase-1.md §1, full-project.md §1.21): real Claude Code and Codex agents each open a
PR/MR on GitHub and GitLab in both sandbox modes; impersonation and out-of-scope writes are blocked in
tests.

**Decision (the user, 2026-12-03): partially signed off — Phase 2 starts now.** The automated half and
the macOS run passed, and one real-account run passed. The other seven real-account runs need tools or
machines the user does not have yet (Codex, a GitLab project, a machine that runs Docker Sandboxes); they
are **deferred, tracked as OQ-16, and must pass before the v1 release (Phase 4 gate)**.

## Passed

| Item                                                                                                                            | Evidence                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automated scenarios P1-I1…I4 (impersonation, file scope and locks, blocked domain with grant and expiry, default-branch pushes) | `tests/scenario/phase1-gate.test.ts`, green on the three PR jobs (Ubuntu, Windows, bare Linux), e.g. PR #35–#38                                                                                                                                                                          |
| macOS (manual `macos` workflow, ADR 0013)                                                                                       | Run 46924926853 on `master`, success                                                                                                                                                                                                                                                     |
| Run 1 — Claude Code · GitHub · Lite (Windows 10)                                                                                | PR https://github.com/dgenerationx321/kdsah-gate/pull/1 — one file in task scope (`src/hello-1.txt`), `HQ-Task: M1-T01` trailer, agent identity as author; `pr.opened` recorded; the Lite proxy blocked an unlisted telemetry domain. Evidence: [phase-1/run-1.json](phase-1/run-1.json) |

Run 1 found two real bugs, both fixed before it passed: Windows could not start a CLI installed as
`claude.exe` (#37), and an agent left offline by a failed start had no way back for the gate run (#38).

## Deferred (OQ-16) — before the v1 release

| #   | Run                         | Needs                                                                                |
| --- | --------------------------- | ------------------------------------------------------------------------------------ |
| 2   | Claude Code · GitHub · sbx  | A machine with Docker Sandboxes (Windows 11, macOS 14+ Apple silicon, Ubuntu 24.04+) |
| 3   | Claude Code · GitLab · Lite | A GitLab project and project access token                                            |
| 4   | Claude Code · GitLab · sbx  | Both of the above                                                                    |
| 5   | Codex · GitHub · Lite       | Codex CLI with an OpenAI account                                                     |
| 6   | Codex · GitHub · sbx        | Codex and a Docker Sandboxes machine                                                 |
| 7   | Codex · GitLab · Lite       | Codex and a GitLab project                                                           |
| 8   | Codex · GitLab · sbx        | All three                                                                            |

Also deferred with them: the sbx `deny-all` setup check (ADR 0019/0022, needs real `sbx policy ls`
output), Claude Code's trust-key format on Windows beyond this run, and replacing any docs-based contract
fixture that differs from real answers (OQ-10). Procedure: docs/runbooks/phase-1-gate.md.
