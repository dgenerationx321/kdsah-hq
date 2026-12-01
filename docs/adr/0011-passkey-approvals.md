# ADR 0011: Passkey approvals

Date: 2026-12-01 · Status: Accepted (decided by the user, OQ-13; revised after an independent security
review the same day) · Phase plan: docs/plans/phase-1.md (P1-17)

## Context

- In Lite mode an agent runs as the user's OS account. Whatever HQ writes to disk (the local CLI token
  in `daemon.json`) and whatever the CLI can do, a prompt-injected agent can do too — including calling
  the user API and approving its own merge (ADR 0009, "What the guard guarantees").
- A pairing code first proposed for OQ-13 does not close this: the agent can run the same CLI, ask for a
  code and pair itself. Approvals must rest on something only the person at the device can produce.
- An independent security review then showed that **no in-process check can be a hard boundary
  against code running as the same OS user**: such code can write HQ's database, patch HQ's files on
  disk, attach a debugger to the daemon, or drive the user's authenticator while the user is present.
  The user chose an **honest Lite mode with a tamper alarm** over a separate OS user per agent.

## Decision

1. **Every approval point** (`POST /api/projects/:id/actions/:actionId`: merge, answers, access, and
   Phase 2's spec, team and milestone) needs a **WebAuthn assertion with user verification** (Windows
   Hello, Touch ID, a security key with PIN or fingerprint) from a passkey registered with HQ.
2. Each approval answers a **challenge bound to one decision**: project, item, decision, a SHA-256 of
   the canonical payload and, for a merge, the **PR head HQ checked**. Challenges are single-use, valid
   for 5 minutes and issued only for an open item (`POST /api/approvals/options`); asking again for the
   same decision replaces the earlier challenge. The merge is refused if the checked head moved after
   the user confirmed it.
3. **Registration:** the first passkey may be added only while **no agent session is alive** (asked
   of the session hosts, not the projections; a host that cannot answer counts as alive), and **agents
   start only once a passkey exists** (checked when a start is queued and again right before the
   session starts). Every later passkey needs an approval from an existing one. Each registration has
   its own slot, and the rule is checked again when the passkey is saved.
4. **Recovery:** `npx kdsah-hq passkeys reset` (local CLI only) first removes every passkey — so no
   agent can start from then on — then, in each project's work queue, revokes every agent's token
   (offline, fresh hash) and ends its session. A start refused at its last check revokes the token it
   minted. If a session cannot be confirmed stopped, the CLI says so and exits non-zero. The user adds
   a new passkey before agents start again; every passkey addition and reset is logged as a warning.
5. **Tamper alarm:** the daemon pins the passkey list (credential ids and public keys) in memory at
   start and changes it only through registration and reset; verification uses the pinned public key,
   reading only the signature counter from the database. If global.db's list differs while the daemon
   runs (a row added, changed or removed outside HQ), **every approval is frozen** with a plain error
   and the fix (`passkeys reset`), and the event is logged. Phase 3's UI and notifier surface the
   alarm. The pin lives in the daemon's memory, so it covers changes **while the daemon runs** only:
   a pin stored elsewhere (e.g. keyed by a keychain secret) would not help, because the same OS user
   can read that secret too.
6. **No debugger:** the CLI starts the daemon with `--disable-sigusr1` (where Node supports it), so a
   same-user process cannot open the inspector by signal; the daemon warns on stderr if an inspector is
   open anyway.
7. WebAuthn needs a domain, so the browser UI is served at `http://localhost:<port>` (RP ID
   `localhost`); the expected origin includes the daemon's port. Attestation is not required (`none`).
8. Passkeys live in global.db (migration 4): credential id, public key, signature counter, name —
   nothing secret. Verification uses `@simplewebauthn/server` 14.1.0 (MIT, pinned).
9. **Telegram notifies only** (user decision): it sends alerts with a link that opens the item in the
   browser, where the passkey confirms it. No approval is accepted from Telegram itself.

## Consequences

- **What this stops:** an agent that holds the local token and calls the API, forges a passkey,
  inserts or swaps a passkey row while the daemon runs, replays or retargets a confirmation, or starts
  a session across a reset — each is refused or raises the tamper alarm. Confirmations cannot be
  reused for other content or another PR head.
- **What it does not stop (honest Lite):** code running as the user can still patch HQ's installed
  files and restart it; stop the daemon, edit global.db and start it again (the new daemon pins what
  it finds); keep a process running outside HQ's sessions and, after a `passkeys reset`, register the
  first passkey before the user does; or trick the user into confirming while they are at the device.
  The passkey list (Settings, `GET /api/passkeys`) shows every passkey with its creation time, so an
  unexpected one is visible; reset again if one appears. **Lite mode is
  for your own trusted agents and repositories; sbx is the hard boundary for untrusted work.** The Lite
  warning in the UI says this in plain words (§1.6, §1.13).
- A machine without a platform authenticator needs a security key, or sbx mode.
- Until the Phase 3 UI exists, tests drive approvals with a software authenticator
  (`@kdsah-hq/daemon/testing`); the product accepts only the user's own passkeys.

## Spec sections changed

§1.6 (sandbox modes: Lite is for trusted work), §1.13 (threat model: approvals need a passkey; tamper
alarm; Telegram), §1.18 (Telegram notifies only), §2.3 (passkey and approval routes; actions need an
approval and are called by the UI only).
