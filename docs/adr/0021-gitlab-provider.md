# ADR 0021: GitLab provider — own REST client, self-hosted base URL, MR mapping

Date: 2026-12-02 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-14)

## Context

§1.11 says GitLab (incl. self-hosted) sits behind the same `GitProvider` as GitHub, "uses `glab` / REST
with a configurable base URL", and the default branch is protected three ways. The spec does not say
how merge requests map to HQ's PR vocabulary, which GitLab states count as checks and reviews, how a
self-hosted instance under a path prefix is addressed, or how protection treats an existing rule.

## Decision

1. **REST over HQ's own `fetch` client, not `glab`** — the same reasons as ADR 0020 (request, cache and
   rate behaviour stay HQ's own; no extra binary on the host). `glab` stays an optional tool for the user.
   The client mirrors the GitHub one: ETag-conditional GETs (bounded cache), the shared `RateBudget`
   (GitLab's `RateLimit-Remaining`/`RateLimit-Reset`, one pool per token) with the reserve for the user's
   actions (`forUserAction()`), `429` pauses until `Retry-After` (else `RateLimit-Reset`, else 60 s) as
   `PROVIDER_RATE_LIMITED`, a 30 s timeout, one GET retry on 502/503/504, zod-validated answers and
   errors in plain words. The token goes in `PRIVATE-TOKEN`.
2. **Base URL**: `accounts.base_url` (ADR 0007) is the instance's web address, possibly with a path
   prefix (`https://git.example.com/gitlab`); the API is `<base>/api/v4`. Only `https://` is accepted
   (plain `http://` on loopback for tests); user info, query and fragment are refused. Pagination
   (`Link: rel="next"`, else `x-next-page`) is followed only under that same API path, so the token
   never leaves the instance.
3. **Project** = its full path (`group/subgroup/project`, URL-encoded). `checkAccess` reads the token's
   role (`project_access`/`group_access`): Developer (30) or above can push and open MRs.
4. **Protection**: a new rule allows no one to push (code arrives only by MR), Maintainers (40) to merge,
   and no force push. An existing rule keeps who may merge and loses every push right and force push
   (`PATCH` with `allowed_to_push` / `_destroy`, GitLab 15.6+). Protected branches cannot be deleted.
5. **MRs as PRs**: `number` = `iid`; `opened`/`locked` → open, `closed`, `merged`; the landed commit is
   the merge commit, else the squash commit, else (fast-forward) the head.
6. **Reviews**: approvals → `approved`; reviewer states (newer GitLab) `requested_changes` →
   `changes_requested`, `reviewed` → `commented`; an older instance without the reviewers endpoint gives
   approvals only.
7. **Checks**: the MR's head pipeline. `success`/`skipped` → success, `failed`/`canceled` → failure,
   anything else (running, manual, scheduled…) → pending; a pipeline for an older commit than the head
   → pending; none → none.
8. **Merge**: `PUT …/merge` with `sha` = the head HQ checked and `squash: false`; GitLab refuses (409) if
   the head moved. The project's merge method (merge commit or fast-forward) is the user's setting.
9. **Revert**: a branch `revert-mr-<iid>-<sha8>` from the default branch, `POST commits/<sha>/revert`
   onto it, then an MR. A fast-forwarded MR has no single commit to revert and gets a plain error.

## Consequences

- The token needs the `api` scope and the Maintainer role to protect the branch (wizard guidance);
  Developer still works for everything else, and HQ's hook and guard layers stay.
- GitLab older than 15.6 cannot tighten an existing protection rule; HQ shows GitLab's refusal.
- Reverting a merge commit relies on GitLab's revert of merge commits (first parent); confirmed at the
  gate run.

## Spec sections changed

§1.11 (GitLab over HQ's own REST client; protection, MR mapping, base URL with a path prefix).
