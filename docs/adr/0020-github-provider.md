# ADR 0020: GitHub provider — own HTTP client, rate budget, merge commits

Date: 2026-12-02 · Status: Accepted (revised after the independent review of PR #30) · Phase plan:
docs/plans/phase-1.md (P1-13)

## Context

§1.11: GitHub through REST + GraphQL, polling with conditional requests and a shared rate budget,
least-privilege tokens, and the default branch protected three ways (provider protection, the pre-push
hook, the guard). The spec does not fix the merge method, how the budget keeps the user's own actions
possible, how protection treats a repository that already has some, or how rate limits surface.

## Decision

1. HQ's own `fetch`-based client (no SDK): ETag-conditional GETs (a 304 costs no rate limit; at most 500
   cached answers), `Link` pagination on GitHub's own host only, GraphQL only where REST has no endpoint
   (reverting a pull request; `/api/graphql` on GitHub Enterprise Server), a 30 s timeout per call, one
   retry of a GET on 502/503/504, and every answer HQ uses validated (zod) — an unexpected one is a plain
   error, never a crash.
2. **Rate budget** per connected account (token), per resource (`core`, `graphql`): background work stops
   at a reserve of 100 remaining requests. `GitProvider.forUserAction()` returns the same provider with
   every call counted as the user's own — the supervisor's merge flow uses it, so a user's confirmed
   merge always goes through. A primary limit (`403/429` with `remaining: 0`) pauses until the reset; a
   secondary one (`retry-after`, a "rate limit" message, `429`) pauses as GitHub says or 60 s. Both
   surface as `PROVIDER_RATE_LIMITED` (HTTP 503) with the time in the fix.
3. **Merges** are merge commits naming the head HQ checked (`GitProvider.merge(n, expectedHead)`): every
   agent commit keeps its `HQ-Task` trailer and GitHub refuses if the head moved since the check.
4. **Branch protection** requires pull requests (zero approvals by default — HQ's gates and the user's
   passkey are the reviews), forbids force pushes and deletion, and applies to admins
   (`enforce_admins`). Protection a repository already has is read first and kept — required checks,
   reviewer counts, push restrictions — only tightened.
5. The token is read from the keychain on each call. Errors in plain words (token, permission, plan,
   repository, conflict).

Revised for PR #32: redirects are followed by hand (at most three) and only on GitHub's own API origin,
since `fetch` would otherwise carry the token wherever a redirect points.

## Consequences

- Repositories that allow only squash merges refuse HQ's merge with a plain conflict error.
- For a fine-grained token, `checkAccess().canPush` reflects the user's role on the repository, not the
  token's grants; a token without Contents write fails at its first push with a plain error.
- Branch protection on a private repository needs a paid GitHub plan; HQ says so and its own two
  layers still apply.

## Spec sections changed

§1.11 (merge method, protection semantics, rate budget), §2.2 (`GitProvider.merge(n, expectedHead?)`,
`forUserAction?`).
