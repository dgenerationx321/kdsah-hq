# ADR 0011: Passkey approvals

Date: 2026-12-01 · Status: Accepted (decided by the user, OQ-13) · Phase plan: docs/plans/phase-1.md (P1-17)

## Context

- In Lite mode an agent runs as the user's OS account. Whatever HQ writes to disk (the local CLI token
  in `daemon.json`) and whatever the CLI can do, a prompt-injected agent can do too — including calling
  the user API and approving its own merge (ADR 0009, "What the guard guarantees").
- A pairing code first proposed for OQ-13 does not close this: the agent can run the same CLI, ask for a
  code and pair itself. Approvals must rest on something only the person at the device can produce.

## Decision

1. **Every approval point** (`POST /api/projects/:id/actions/:actionId`: merge, answers, access, and
   Phase 2's spec, team and milestone) needs a **WebAuthn assertion with user verification** (Windows
   Hello, Touch ID, a security key with PIN or fingerprint) from a passkey registered with HQ.
2. Each approval answers a **challenge bound to one decision** (`{ projectId, actionId, decision }`),
   single-use and valid for 5 minutes, issued by `POST /api/approvals/options`. A confirmation can never
   be replayed for another item or another decision.
3. **Registration:** the first passkey may be added only while **no agent is running**, and **agents start
   only once a passkey exists** — so an agent never gets the chance to register its own. Every later
   passkey needs an approval from an existing one (`purpose: "add-passkey"`).
4. **Recovery:** `npx kdsah-hq passkeys reset` (local CLI only) **stops every agent session first**, then
   removes every passkey; the user adds a new one before agents start again.
5. WebAuthn needs a domain, so the browser UI is served at `http://localhost:<port>` (RP ID
   `localhost`); the expected origin includes the daemon's port. Attestation is not required (`none`):
   the protection comes from the registration rule in 3, not from the authenticator's make.
6. Passkeys live in global.db (migration 4): credential id, public key, signature counter, name —
   nothing secret. Verification uses `@simplewebauthn/server` 14.1.0 (MIT, pinned).

## Consequences

- An agent that reads every file under HQ's folder, holds the local token and drives a browser still
  cannot approve anything: it cannot pass user verification on the user's authenticator.
- A machine without a platform authenticator needs a security key, or sbx mode.
- Until the Phase 3 UI exists, tests drive approvals with a software authenticator
  (`@kdsah-hq/daemon/testing`); the product accepts only the user's own passkeys.

## Spec sections changed

§1.13 (threat model: approvals need a passkey), §2.3 (passkey and approval routes; actions need an
approval).
