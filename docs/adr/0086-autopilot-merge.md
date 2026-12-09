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
   - A PR whose diff touches any of these: secrets and keys (`.env*`, `*.pem`, `*.key`, `id_*`,
     `credentials*`, `secrets*`, `.npmrc` and similar), CI and git hooks (`.github/`, `.gitlab-ci.yml`,
     `.circleci/`, `Jenkinsfile`, `.husky/`, `.gitattributes`, `.gitmodules`), or HQ's own settings,
     budgets and roles (`.kdsah-hq/`).
   - A diff HQ could not see whole, or the diff of another head.
   - A revert.
   - Everything while the project is paused or emergency-stopped.
   - A merge that fails (for example, a conflict).
   - A held PR stays in the Inbox as before, and HQ writes the user a note with the reason and the path.
     The same head is not looked at again.
4. **Logged as Autopilot's.** The item's `action.resolved` is `by: "autopilot"` and the PR's `pr.merged`
   is `by: "auto"`, both with actor `hq`. The timeline shows them, and the user's own merges stay
   `user`.

## Consequences

- In Autopilot with the setting on, the four approval points become three for ordinary PRs. The merge
  is still approved, by the user's standing, passkey-confirmed choice and HQ's checks and gates.
- The phase gate's "four approval points in both modes" holds for Autopilot without the setting.
- The risk list can grow. Anything that runs with the repo's power or holds a secret belongs on it.
