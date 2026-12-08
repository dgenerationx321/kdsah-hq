# Fix: setup wizard findings from the first local run (ADR 0070)

Status: Done (PR #101, merged 2026-12-08) · Branch: `fix/setup-wizard-findings`

From the user's first local run (Windows): the repository step was green with no GitHub token, the test
run waited silently (recovery failed: no token), the AI-accounts step did not say a subscription signs in
later, and the Office HUD covered the agent sheet.

- `shared/api.ts`: `project.gitToken`, `project.blocked`.
- Daemon: `setupState` computes both (`accountFor`, `supervisor.recoveryError`); the test-run route
  refuses without a token first; the supervisor keeps its last recovery error.
- UI: repository step done only with a token, with the connect form in the connected view; test-run step
  shows the waiting reason and the sign-in hint; AI-accounts step lists accounts; sheet/dialog/tooltip
  layers. English and Hindi strings.
- Tests: model (token rule), setup routes (state + refusal, GitLab token does not count for GitHub),
  task-flow (the reason appears while recovery fails, clears after).
- Also: `docs/plans/fix-cli-open-browser.md` marked Done (#99 merged).

Checks: lint, typecheck, unit, scenario, build, e2e.
