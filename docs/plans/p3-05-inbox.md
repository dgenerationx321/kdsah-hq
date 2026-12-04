# P3-05 Inbox and passkeys

Spec: full-project.md §1.7 (access requests in the Inbox), §1.8 (`ask_user`), §1.9 (the four approval
points, merge with checks and gate reports), §1.12 (revert, escalation), §1.13 (passkeys), §1.14 (budget
warnings in the Inbox), §1.15 (Inbox screen, "Needs you"), §2.3 (actions, approvals and passkeys routes);
ADR 0011 (passkey ceremony), ADR 0035 (team edit), ADR 0039 (spec), ADR 0040 (milestone review), ADR 0041
(escalation), ADR 0042 (revert merge item), ADR 0045 §8 (the PR diff moves here); docs/plans/phase-3.md
§3 "Approvals", P3-05.
Branch: `feat/p3-inbox` (part A), `feat/p3-inbox-cards` (part B)
Status: In progress
Stopped at / next step: part A merged (PR #71); part B in review (PR open).

Two PRs, so each review stays readable:

- **A — passkeys and the diff:** the PR diff (a `GitProvider` method on GitHub, GitLab and the local
  provider, a daemon route), Inbox items that only inform (budget, sign-in) can be closed, the shared
  passkey ceremony in the UI, the Passkeys screen, `/passkey` redirects there, daemon error codes in Hindi
  and English.
- **B — the Inbox:** one list (newest first, filters) with a card for each of the nine `ActionKind`s,
  every decision confirmed with the passkey bound to its payload and head.

## Design (ADR 0051 in A)

### PR diff (A)

- `GitProvider.diff(n, head): Promise<PrDiff>` (shared): what merging the PR at exactly `head` brings in,
  against the merge base with the default branch — `{ base, head, files: [{ path, previousPath?, status:
added | modified | removed | renamed, additions, deletions, patch? }], truncated }`.
  - GitHub: `GET /repos/:o/:r/compare/<default>...<head>` (one call, up to 300 files, per-file patch).
  - GitLab: `GET /projects/:id/repository/compare?from=<default>&to=<head>&straight=false`.
  - Local (tests): `git diff --numstat` / `git diff` of `<default>...<head>` in the bare repo.
  - Limits so a huge PR cannot flood the browser: at most 300 files; a patch over 64 KB is left out (the
    file still listed with its counts); 1 MB of patches in total; `truncated` says so.
- Daemon: `GET /api/projects/:id/prs/:number/diff` → the diff at the head the merge approval binds to
  (`pullRequests[n].headSha`, as `actionBinding`), through the user's rate reserve (`forUserAction`,
  ADR 0020). Cached per project, PR and head (a head is immutable), small LRU. No provider wired: 409
  with a plain fix. Unknown PR: 404.

### Inbox items that only inform (A)

- `budget` (§1.14) and `auth` (§1.6 "an expired login becomes an action item") ask for nothing the item
  itself can do: the fix is elsewhere (raise the limit in Settings, sign in from Team). Today they stay
  open forever and keep "Needs you" up. They can now be closed with `approve` and no payload ("Done"),
  confirmed with the passkey like every resolve (§2.3); `action.resolved approved`. Nothing else
  changes: a budget pause still needs the raised limit and a resume (ADR 0032 §5).

### Passkey ceremony in the UI (A)

- `data/passkey.ts`: WebAuthn JSON helpers (the browser's `parse…FromJSON` / `toJSON` where present, a
  small fallback otherwise), and two ceremonies on the API client:
  - `confirm(request)`: `POST /api/approvals/options` with the decision (or `add-passkey`), then
    `navigator.credentials.get`, returning the `ApprovalProof` the caller sends with its request.
  - `register(name)`: options (with an `add-passkey` proof when a passkey exists), `create`, save.
- `usePasskeyAction` hook: one state machine for every approval button — idle → waiting for the device
  → sending → done / error, cancel (`NotAllowedError`) shown as "cancelled, try again", never a raw
  error. Not `localhost` or no WebAuthn: the button says why instead of failing.
- Errors: daemon error codes map to a Hindi / English lead sentence (`APPROVAL_REQUIRED`, `CONFLICT`,
  `NOT_FOUND`, `VALIDATION_FAILED`, `PROVIDER_*`, `UNAUTHORIZED` …); the daemon's own message and fix
  follow in English (they name exact things). Closes the P3-04 follow-up for the Inbox and Passkeys.

### Passkeys screen (A)

- `/passkeys` (already an app route): the list (name, added, last used), "Add a passkey" with a name;
  the first one needs no approval (only while no agent runs, ADR 0011), every later one asks an existing
  passkey first. Reset stays CLI-only (`npx kdsah-hq passkeys reset`), shown as a hint.
- `/passkey` answers `302 /passkeys` (the fragment with the token survives a redirect); the CLI link
  points at `/passkeys`. The P1-18 static page and its assets are removed.

### Inbox (B)

- `/p/:id/inbox`: one list, newest first; filters: open / resolved / all and by kind (chips). "Needs
  you" in the HUD links here, `N` too. Each row opens its card inline (one open at a time, keyboard: list
  of buttons, `aria-expanded`).
- Cards (data from the store; the spec and milestone review texts from their read routes):
  - **spec** (approval 1): the spec text, each question with its suggested default as the answer field;
    approve (answers) or send back (comment).
  - **team** (approval 2): agents (role, count, CLI, tier, why), reason, parallel max, estimate, the
    draft plan (milestones and tasks) and pending changes to approved tasks; approve, edit (count, CLI,
    tier, names, remove a role) or send back.
  - **merge** (approval 3): PR title and number, checks and each gate's latest report (verdict,
    findings), the diff at the bound head (files with counts, patches collapsed); a revert's item says
    it is a revert (OQ-23, ADR 0042); approve or deny.
  - **milestone** (approval 4): the review text; approve or send back.
  - **question**: the agent, the question, an answer field.
  - **access**: agent, task, what and why; allow for one hour / this agent / the project, or deny.
  - **auth**, **budget**: the message and where to fix it (Team / Settings links); Done.
  - **escalation**: the PR and the gate's findings; send back (note), merge anyway, abandon (note).
- Every decision button runs `usePasskeyAction` bound to exactly that decision and payload (the merge
  head is bound by the daemon).

## Tests

- A: provider `diff` contract tests (GitHub and GitLab with recorded answers, local with real git):
  statuses, renames, limits, truncation; route (head bound, cache, 404 / 409); budget / auth Done with
  the passkey; `/passkey` redirect and the CLI link; `passkey.ts` conversions; error-code map; e2e with a
  CDP virtual authenticator holding the passkey global-setup registered: Passkeys screen lists it, adds a
  second (approval then creation), screenshots light / dark, English / Hindi.
- B: per-card unit tests of payload building; e2e on seeded items of every kind: answer a question,
  approve access, send back a spec, edit a team, close a budget item — each with the virtual
  authenticator; screenshots of each card in both themes and languages.

## Notes from building part B

- A watchdog escalation (a stuck agent) has no PR or gate, so OQ-22's choices do not apply; it is closed
  with "Done" like budget and sign-in notices (ADR 0051 §4).
- The merge card waits for the diff before "Merge" is enabled, and sends the diff's head with the
  approval, so a newer push is refused (ADR 0051 §3).
- First load grows to about 161 kB gzipped (budget 180 kB): the Inbox ships in the main chunk; P3-14
  measures it with every screen and splits screens into chunks if needed.

## Follow-ups

- Telegram buttons for the same decisions: P3-12.
