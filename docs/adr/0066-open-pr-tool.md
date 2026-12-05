# ADR 0066: `open_pr` — HQ opens an agent's pull request

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md (found while planning P3-13 part C)

## Context

§1.11 has every task end in a PR/MR that the user merges, and the Phase 1 gate has real agents open one.
Agents push their task branch with HQ's credential helper (ADR 0018) but hold no GitHub or GitLab token
(ADR 0020/0021: HQ calls the provider APIs itself; `gh`/`glab` are optional and, in sbx, unavailable).
Only the fake agent opened PRs — straight through the provider — so a real agent had no way to open one.
§1.8's tool table had no tool for it.

## Decision

1. **A Team MCP tool, `open_pr { taskId, title, body }`** (workers; §1.8 updated). HQ opens the PR/MR
   with the project's provider, as the user's token allows, from **the caller's own current task's
   branch** — never another agent's task, never before the task is started, never another branch. This
   attempt's PR is returned instead of opening a second one: the PR HQ already linked to the task, else an
   open PR of the branch. A merged or closed PR of an earlier attempt (a reverted task is redone on a
   branch of the same name) is not this attempt's. The branch's PRs are looked up with one call for this
   repository's branch only (`GitProvider.pullRequestsForBranch`: GitHub `head=owner:branch`, GitLab
   `source_branch`, a fork's branch of the same name left out). Calls for one branch run one at a time,
   and a create the provider refuses is checked again (a PR opened meanwhile is that one).
2. **The title** gets the task id in front (`[M1-T07] …`), replacing any other id the agent wrote, since
   HQ links PRs to tasks by the title (§1.11); the body ends with `HQ-Task: <id>`.
3. **Then as before.** HQ records `tool.used` (`open_pr`, `#<n>`) and reads the provider's PRs at once
   (the usual reconciliation records `pr.opened` and starts checks and gates). Merging stays the user's
   (approval 3); the lead still has no PR or merge tool (part C of P3-13 decides the test-run exception).
4. **The provider** is the one the agents' wiring has for the project, else the daemon's provider
   factory (ADR 0064). Tools that wait on the provider use an async guard with the same ACL check.
5. **The fake agent's `open_pr` step calls this tool**, so every scenario test opens PRs the way a real
   agent does; the `git-workflow` and `dev-task-workflow` skills tell agents to call it.

## Consequences

- The Phase 1 real runs (deferred, OQ-16) can now open PRs in both sandbox modes.
- A token without pull-request rights fails `open_pr` with the provider's reason, which the agent passes
  to the lead.
