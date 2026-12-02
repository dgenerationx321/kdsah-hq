# ADR 0020: GitHub provider — own HTTP client, rate budget, merge commits

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-13)

## Context

§1.11: GitHub through REST + GraphQL, polling with conditional requests and a shared rate budget,
least-privilege tokens. The spec does not fix the merge method, how the budget protects the user's own
actions from background polling, or how rate limits surface as errors.

## Decision

1. HQ's own `fetch`-based client (no SDK): ETag-conditional GETs (a 304 costs no rate limit), `Link`
   pagination, GraphQL only where REST has no endpoint (reverting a pull request).
2. One `RateBudget` per GitHub host, shared by all projects: background work stops at a reserve of 100
   remaining requests so the user's merge or protect action still goes through; a secondary limit
   (`429`, or `403` with `retry-after`) pauses every call until the time GitHub gives.
3. Rate limits surface as `PROVIDER_RATE_LIMITED` (HTTP 503) with the reset time in the fix; other
   errors in plain words (token, permission, repository, conflict).
4. Merges are **merge commits** naming the expected head (`sha`), so every agent commit keeps its
   `HQ-Task` trailer and a newer push is never merged by surprise.
5. The token is read from the keychain on each call.

## Consequences

- Repositories that only allow squash merges refuse HQ's merge with a plain conflict error; a per-project
  merge method can follow if needed.

## Spec sections changed

§1.11 (merge method; rate budget reserve; `PROVIDER_RATE_LIMITED`).
