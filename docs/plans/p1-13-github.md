# P1-13 GitHub provider

Spec: full-project.md §1.11 (git providers, least-privilege credentials, polling with conditional
requests and a shared rate budget), §2.2 (`GitProvider`); OQ-10; ADR 0020.
Goal: HQ drives a GitHub repository — access check, branch protection, PRs, reviews, checks, merge,
revert — over its own HTTP client, with conditional polling and a rate budget shared by all projects.
Branch: `feat/p1-github`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-14.

## Design (ADR 0020)

- `github/client.ts`: `fetch`-based REST + GraphQL; `If-None-Match` with an ETag cache (304s cost no
  rate limit); `Link` pagination with a stop condition; `RateBudget` shared per GitHub host (a reserve
  of 100 requests for the user's actions; secondary limits pause on `retry-after`); errors in plain
  words with a fix (401 token, 403 permission, 404 repo, 405/409/422 conflict); new error code
  `PROVIDER_RATE_LIMITED` (503).
- `github/provider.ts`: `checkAccess` (push permission, default branch, protection),
  `protectDefaultBranch` (no force pushes, no deletion), PRs (create against the default branch, list
  with `since`), reviews, checks (check runs + commit statuses), `merge` (merge commit, `sha` = the head
  read just before), `revert` (GraphQL `revertPullRequest`).
- The token comes from the keychain on every call (`token()`), never stored in the client.

## Tests

Contract tests with GitHub-shaped responses replayed by an injected fetch: conditional GET + 304,
pagination and `until`, secondary limit back-off, reserve, plain errors, every provider method.

## Review fixes (independent review of PR #30)

- Blocking: the reserve now protects the user: `forUserAction()` counts every call of the merge flow as
  theirs (supervisor uses it). Test: merge succeeds at 50 remaining.
- Blocking: protection requires PRs (direct pushes blocked), applies to admins, and keeps existing
  protection (checks, reviewer counts, restrictions).
- `merge(n, expectedHead)` with the head HQ checked; primary/secondary limits recognised and paused;
  budget per resource; 30 s timeout, one GET retry on 5xx; zod-validated answers; bounded ETag cache;
  GHES GraphQL URL; check runs paginated; next links on GitHub only; dates compared as times.
