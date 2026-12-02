# ADR 0021: GitLab provider — own REST client, self-hosted base URL, MR mapping

Date: 2026-12-02 · Status: Accepted (revised after the independent review of PR #32) · Phase plan:
docs/plans/phase-1.md (P1-14)

## Context

§1.11 says GitLab (incl. self-hosted) sits behind the same `GitProvider` as GitHub, "uses `glab` / REST
with a configurable base URL", and the default branch is protected three ways. The spec does not say
how merge requests map to HQ's PR vocabulary, which GitLab states count as checks and reviews, how a
self-hosted instance under a path prefix is addressed, or how protection treats an existing rule.

## Decision

1. **REST over HQ's own `fetch` client, not `glab`** — the same reasons as ADR 0020 (request, cache and
   rate behaviour stay HQ's own; no extra binary on the host). `glab` stays an optional tool for the user.
   The client mirrors the GitHub one and shares its HTTP pieces: ETag-conditional GETs (bounded cache),
   the shared `RateBudget` (GitLab's `RateLimit-Remaining`/`RateLimit-Reset`, one pool per token) with
   the reserve for the user's actions (`forUserAction()`), `429` pauses until `Retry-After` (else
   `RateLimit-Reset`, else 60 s) as `PROVIDER_RATE_LIMITED`, a 30 s timeout, one GET retry on
   502/503/504, zod-validated answers and errors in plain words. The token goes in `PRIVATE-TOKEN`.
2. **Base URL and where the token goes**: `accounts.base_url` (ADR 0007) is the instance's web address,
   possibly with a path prefix (`https://git.example.com/gitlab`); the API is `<base>/api/v4`. Only
   `https://` is accepted (plain `http://` on loopback for tests); user info, query and fragment are
   refused. Redirects are followed by hand (`fetch` would carry `PRIVATE-TOKEN` anywhere), at most three,
   and pagination (`Link: rel="next"`, else `x-next-page`) likewise — only under that same API path. The
   GitHub client does the same on GitHub's own API origin (ADR 0020).
3. **Project** = its full path (`group/subgroup/project`, URL-encoded). `checkAccess` reads the token's
   role (`project_access`/`group_access`): Developer (30) or above can push branches and open MRs. The
   branch counts as protected only if no other matching rule (a wildcard such as `*`) still allows pushes.
4. **Protection**: a new rule allows no one to push (code arrives only by MR), Maintainers (40) to merge,
   and no force push. An existing rule keeps who may merge and loses every push right and force push
   (`PATCH` with `allowed_to_push` / `_destroy`, GitLab 15.6+). GitLab applies the most permissive
   matching rule, so a wildcard rule that still allows pushes to the default branch is reported
   (`CONFLICT` naming the rule and the fix); HQ does not change it, because it also covers other branches
   (the agents' own). Protected branches cannot be deleted.
5. **MRs as PRs**: `number` = `iid`; `opened`/`locked` → open, `closed`, `merged`; the landed commit is
   the merge commit, else the squash commit, else (fast-forward) the head.
6. **Reviews**: approvals → `approved`; reviewer states (newer GitLab) `requested_changes` →
   `changes_requested`, `reviewed` → `commented`; an older instance without the reviewers endpoint gives
   approvals only.
7. **Checks**: the MR's head pipeline. `success` → success; `failed`/`canceled` → failure; `skipped`
   ran nothing → none; anything else (running, manual, scheduled…) → pending. A branch pipeline for an
   older commit than the head → pending; a merged-results or merge-train pipeline
   (`refs/merge-requests/<iid>/merge|train`) runs on a temporary merge commit and counts for the head.
8. **Merge**: `PUT …/merge` with `sha` = the head HQ checked and `squash: false`; GitLab refuses (409) if
   the head moved. GitLab can accept the call and still not merge (a server hook, a conflict): HQ reads
   the answer and reports `merge_error` unless the MR is merged (a `locked` MR is read once more). A 401
   here means the token's role may not merge into the branch (`FORBIDDEN`), not a bad token. A `locked`
   MR is already being merged. The project's merge method (merge commit or fast-forward) is the user's
   setting.
9. **Revert**: a new branch `revert-mr-<iid>-<sha8>-<time>` from the MR's target branch,
   `POST commits/<sha>/revert` onto it, then an MR; if the revert fails the branch is removed. A
   fast-forwarded MR has no single commit to revert and gets a plain error.

## Consequences

- The token needs the `api` scope and the Maintainer role: protecting the branch needs it, and once HQ's
  rule is in place only Maintainers merge (wizard guidance). A Developer token can push branches and open
  MRs but not merge; HQ says so in plain words.
- GitLab older than 15.6 cannot tighten an existing protection rule; HQ shows GitLab's refusal.
- Reverting a merge commit relies on GitLab's revert of merge commits (first parent); confirmed at the
  gate run.

## Spec sections changed

§1.11 (GitLab over HQ's own REST client; protection, MR mapping, base URL with a path prefix).
