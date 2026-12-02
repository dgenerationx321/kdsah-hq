# P1-14 GitLab provider

Spec: full-project.md §1.11 (git providers incl. self-hosted GitLab, least-privilege credentials,
polling with conditional requests and a shared rate budget), §1.5 (`accounts.base_url`), §2.2
(`GitProvider`); ADR 0007, ADR 0020, ADR 0021.
Goal: HQ drives a GitLab project on gitlab.com or a self-hosted instance (also under a path prefix) —
access check, branch protection, MRs, reviews, pipelines as checks, merge, revert — through the same
`GitProvider` contract as GitHub.
Branch: `feat/p1-gitlab`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-15.

## Design (ADR 0021)

- `gitlab/client.ts`: `fetch` client under `<base>/api/v4` (`gitlabApiBase` validates the address),
  `PRIVATE-TOKEN`, ETag cache, the shared `RateBudget` (`createRateBudget(reserve, "GitLab")`) fed from
  `RateLimit-*`, 429 handling, timeout, GET retry, same-API pagination (`Link`, `x-next-page`),
  `forAction()`.
- `gitlab/provider.ts`: `createGitlabProvider({ project, client })` — zod schemas for every answer;
  protection create/tighten; MR mapping; approvals + reviewer states; head pipeline; merge with `sha`;
  revert via branch + revert commit + MR; `forUserAction()`.
- `RateBudget` messages name the service (GitHub or GitLab).

## Tests (contract, recorded GitLab shapes)

- Client: token header and ETag cache; self-hosted base URL with a path prefix; https-only addresses;
  pagination stays on the API (Link and `x-next-page`); 429 pause; the reserve lets the user's merge
  through; GET retry; plain errors (401/403/404).
- Provider: access by role and empty project; protection new / tightened / already tight; MR create;
  list with `updated_after` and state mapping (merge, fast-forward, locked); reviews; pipeline states
  incl. a pipeline for an older commit; merge with the checked head, closed MR refused, 409 → conflict;
  revert flow, fast-forward and unmerged refused; unexpected answers explained.
- Real GitLab (gitlab.com and a self-hosted instance): at the gate run.
