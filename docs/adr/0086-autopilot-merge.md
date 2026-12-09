# ADR 0086: Autopilot merges PRs that pass every gate, when the user turns it on (OQ-37)

Date: 2026-12-09 · Status: Accepted (the user's choice) · Amends §1.9 (control modes) and the third
approval point

## Context

The user wants less intervention: every merge waiting for them slows the team down. §1.9 says that in
every mode the lead never merges to the default branch, and the merge is the user's third approval
point.

The user chose: in Autopilot, HQ merges a PR by itself once its checks and the QA, Security and Review
gates pass, and notifies the user. A failed or risky PR (secrets, CI, budget files) still waits, every
merge is logged, and Copilot is unchanged.

## Decision

1. **A setting, off by default.**
   - `limits.autoMerge` in `project.json` turns this on. It applies only in Autopilot.
   - Turning it on widens what HQ may do, so it needs the passkey (ADR 0043), like turning Autopilot on.
     Turning it off narrows and needs no passkey.
   - Settings shows it under the Autopilot limits, with a plain explanation.
2. **HQ merges, never the lead.**
   - After each poll's reconcile, inside the project's queue, HQ looks at the open merge items. Such an
     item exists only once the PR's checks and every required gate passed.
   - HQ merges each one at exactly the head its checks ran on, through the same path as the user's merge.
     That path refuses a moved head and a conflict.
   - The lead's tools are unchanged: it still never merges.
3. **What stays the user's.**
   - A PR whose diff touches any of these (the first path is named):
     - **secrets and keys**, by the guards' own lists (`isSecretRepoPath`);
     - **agent and HQ control files**: `.claude/`, `.codex/`, `.agents/`, `.mcp.json`, the role
       file, and `.kdsah-hq/` (settings, budgets, roles);
     - **CI, git hooks and files that run by themselves** in a checkout or an editor: `.github/`,
       `.gitlab-ci.yml`, `.circleci/`, `.buildkite/`, `.travis.yml`, `bitbucket-pipelines.yml`,
       `Jenkinsfile`, `.husky/`, `.githooks/`, `.vscode/`, `.devcontainer/`, `.envrc`, pre-commit and
       lefthook configs, `CODEOWNERS`, `.gitattributes`, `.gitmodules`;
     - **dependency manifests and lockfiles** (`package.json`, lockfiles, `requirements.txt`, `Cargo`,
       `go.mod` and similar), whose install scripts and package sources run at the next install on the
       user's machine, outside the checks' sandbox.
   - Paths match case-insensitively and by bare name, so a symlink named `.github` counts too.
   - A diff HQ could not see whole, or the diff of another head.
   - A revert.
   - Everything while the project is paused or emergency-stopped. Pause, mode and setting are checked
     again right before the merge, after the diff was read.
   - A merge the provider refuses (a conflict, the PR not open). A provider that is briefly down is
     tried again at the next poll.
   - A held PR stays in the Inbox as before. HQ writes the user one note per PR head with the reason
     and the path; it is not repeated after a restart.
4. **Notified.** On Telegram, a merge item Autopilot will take is not announced. Each Autopilot merge
   and each held PR is announced under a new choice, "Autopilot merged or held a pull request", which
   is on by default, also in settings files saved before it existed.
5. **Logged as Autopilot's.** The item's `action.resolved` is `by: "autopilot"` and the PR's `pr.merged`
   is `by: "auto"`, both with actor `hq`. The timeline shows them, and the user's own merges stay
   `user`.

## Consequences

- In Autopilot with the setting on, the four approval points become three for ordinary PRs. The merge
  is still approved, by the user's standing, passkey-confirmed choice and HQ's checks and gates.
- The phase gate's "four approval points in both modes" holds for Autopilot without the setting.
- The risk list can grow. Anything that runs with the repo's power or holds a secret belongs on it.
- Holding every dependency change is the safe default. Early PRs often add dependencies, so they wait
  for the user. If the user wants fewer interruptions, a later setting can let Autopilot merge
  dependency changes (OQ-37 note).
