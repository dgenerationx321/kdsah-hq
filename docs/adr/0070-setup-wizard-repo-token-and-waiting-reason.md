# ADR 0070: The repository step needs a token; the wizard says why agents wait

Date: 2026-12-08 · Status: Accepted · Found in the user's first local run on Windows (Phase 4)

## Context

The user registered a GitHub repository with `kdsah-hq` in its folder, then went through the wizard. The
repository step showed a green tick because a project existed; its token picker appears only on the
"paste an address" and "start a new one" paths, so no token was ever asked for. The setup test run was
accepted, the supervisor's recovery failed every poll ("No github.com token is connected for this
project"), the scheduler skips a project still recovering, so the lead was never hired, and the wizard
said only "Waiting for the lead to start…". The AI-accounts step said "Connected so far: 1" with no hint
that a subscription account signs in later, per agent. Separately, sheets and dialogs had no stacking
order, so the Office HUD (`z-10`) covered the agent sheet.

## Decision

1. `SetupStateView.project.gitToken`: a GitHub or GitLab token this project may use exists for its
   remote's host (the same rule the provider factory uses, `accountFor`); true for a project with no such
   remote. The repository step is done only with it, so the steps after it (stack, test run, PRD) say the
   repository step comes first.
2. The connected-repository view, when the token is missing, says so and shows the connect form for that
   provider, with "this project only" ticked and, for a self-hosted GitLab, the instance address filled in
   from the remote; the wording names GitHub's fine-grained token or GitLab's project access token.
3. `POST …/setup/test-run` refuses without that token, before its other checks (the repository step comes
   first in the wizard).
4. `AgentSupervisor.recoveryError(projectId)`: the last recovery error while recovery keeps failing (HQ's
   own message for an `HqError` — which may quote a git host's own error text, never a credential, as HTTP
   errors already do — and a generic sentence otherwise). Only recovery errors are kept; a reconcile
   failure of a project registered while the daemon runs is not shown (a known limit).
   `SetupStateView.project.blocked` carries it; the test-run step shows "HQ is waiting: …".
5. While the test run waits for the lead, the step says a subscription lead signs in once on the Team
   screen (Sign in agents), with a link. The AI-accounts step lists the connected accounts (name,
   provider, kind) and, for a subscription, says each agent signs in when it first starts.
6. Layers: sheets `z-40`, dialogs and tooltips `z-50`, above page layers such as the Office HUD.

## Consequences

The wizard no longer shows a green repository step that cannot run agents, and a project that cannot
recover says why instead of waiting silently.
