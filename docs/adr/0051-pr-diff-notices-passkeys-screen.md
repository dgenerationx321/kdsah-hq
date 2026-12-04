# ADR 0051: The PR diff, closing items that only inform, the Passkeys screen

Date: 2026-12-04 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-05 (docs/plans/p3-05-inbox.md)

## Context

The merge card has to show what the passkey approves: the diff at the head the approval binds to (ADR
0011). ADR 0045 §8 moved that read here, because it needs a new `GitProvider` method. Two smaller gaps
showed up while the Inbox was being planned:

- `budget` items (§1.14, ADR 0032 §5) and `auth` items (§1.6 "an expired login becomes an action item")
  ask for nothing the item can do. The fix lives elsewhere: raise the limit in Settings, or sign in from
  Team. The actions route refused every decision on them, so they stayed open forever and kept "Needs
  you" up.
- The P1-18 passkey page was a stand-in until the web UI existed. Phase 3 replaces it with the Passkeys
  screen (phase-3.md §3 "Approvals").

## Decision

1. **`GitProvider.diff(n, head): Promise<PrDiff>`**. It returns what merging the PR at exactly `head`
   brings in, measured from its merge base with the default branch:
   `{ base, head, files: [{ path, previousPath?, status, additions, deletions, patch? }], truncated }`.
   - GitHub: `compare/<default>...<head>`, one call.
   - GitLab: `repository/compare` with `straight=false`, plus `merge_base` for the base commit; the
     line counts come from the hunks.
   - Local (tests): `git diff -M` of the merge base and the head in the bare repository.
   - Every provider refuses a `head` that is not a commit id, before it reaches a URL or git.
2. **Limits** (`PR_DIFF_LIMITS`), applied in one place:
   - at most 300 files;
   - a patch over 64 KB is left out, but its file stays listed with its counts;
   - patches stop at 1 MB in total;
   - `truncated` reports any of these cuts, and also the provider's own (GitHub's 300-file list, a GitLab
     compare timeout).
3. **`GET /api/projects/:id/prs/:number/diff`**:
   - It reads the diff at `pullRequests[n].headSha`, the head `actionBinding` binds a merge approval to.
     What the card shows is therefore what the passkey confirms.
   - The provider call counts as the user's own (`forUserAction`, ADR 0020).
   - Results are kept in a small cache keyed by project, PR and head. A commit never changes, so neither
     does its diff.
   - Errors: 409 when no provider is wired, 404 for a PR HQ does not know, 400 for a bad number.
   - Two requests at once share one provider call (the pending answer is cached; a failure is not).
   - `POST /api/approvals/options` takes the `head` of the diff the card shows. If the PR has moved on
     since, it is refused (409), so a passkey never confirms a push the user did not see. The decision
     itself is checked against the head again when it arrives (the binding).
   - GitLab reads the merge base in a second call; if the default branch moves in between, `base` can
     be newer than the compare's, while the files are still exactly the compare's.
4. **Items that only inform.** A `budget` or `auth` item is closed with `approve` and no payload ("Done"),
   resulting in `action.resolved approved`. Like every resolve it needs the passkey (§2.3). Nothing else
   changes: a budget pause still needs a raised limit and a resume (ADR 0032 §5), and the sign-in queue
   still shows who must sign in. A watchdog escalation (`ref` `watchdog:…`, a stuck agent, ADR 0031) is
   the same kind of item: it has no PR or gate to decide (OQ-22's three choices are for gate
   escalations), so it is closed the same way; what to do about the agent (help it, stop it, change the
   plan) happens elsewhere. Added with the Inbox cards (P3-05 part B).
5. **Passkeys screen and the old link.**
   - `/passkeys` lists the passkeys (name, when added, when last used) and adds one. The first is added
     directly, only while no agent runs. Every later one is confirmed first with an existing passkey
     (ADR 0011), which the browser enforces too: a device that already holds HQ's passkey cannot make a
     second one, and the screen says so.
   - `/passkey` answers `302 /passkeys`. The browser keeps the `#t=` fragment across the redirect.
   - The CLI link (`/api/browser-link`) points at `/passkeys`.
   - The P1-18 static page, its script and its style are removed.
   - Reset stays CLI-only.
6. **One ceremony in the browser** (`data/passkey.ts`, `usePasskeyAction`). The flow is: ask for a
   challenge bound to the decision, `navigator.credentials.get`, then send the decision with the proof.
   - A cancelled device prompt reads "try again", never as an error.
   - A page that is not on `localhost`, or a browser without WebAuthn, is told why.
   - Daemon error codes get a lead sentence in Hindi or English; the daemon's own message and fix follow
     in English, since they name exact things.

## Consequences

- The merge card can show the exact diff the user approves. A force-push after the checks changes the
  head, which changes both the diff and the binding.
- Budget and sign-in notices leave the Inbox once the user has dealt with them.
- End-to-end tests confirm with a real WebAuthn ceremony: Chrome's virtual authenticator holds the
  passkey that global-setup registers.

## Spec sections changed

- §2.2 `GitProvider` gains `diff`.
- §2.3 gains the diff route and the `/passkey` redirect; the actions row notes the "Done" decision; the
  approvals row notes the optional `head`.
