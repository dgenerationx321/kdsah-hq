# P1-17 Passkey approvals

Spec: full-project.md §1.6 (agent identity), §1.9 (approval points), §1.13 (threat model), §2.3;
OQ-13 (decided by the user: passkey approvals), ADR 0009 (guard limits), ADR 0011.
Goal: no agent can approve its own work, even one that reads every file HQ writes.
Branch: `feat/p1-passkey-approvals`
Status: In review (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-06.

## Design

- `approvals/approval-service.ts` (`@simplewebauthn/server` 14.1.0, MIT, pinned): registration
  options/verification (user verification required, attestation `none`), approval challenges bound to
  `{ projectId, actionId, decision }` (single use, 5 min), verification (signature, counter, origin
  `http://localhost:<port>`, RP ID `localhost`), reset.
- `approvals/passkey-store.ts` + global.db migration 4 (`passkeys`: public keys only).
- Routes: `GET /api/passkeys`, `POST /api/passkeys/options` (first passkey only while no agent runs;
  later ones need an `add-passkey` approval), `POST /api/passkeys`, `POST /api/approvals/options`,
  `POST /api/passkeys/reset` (local CLI only; stops every agent first). The actions route verifies the
  approval before resolving anything; `APPROVAL_REQUIRED` → 403.
- Supervisor: `canStartAgents` (a passkey exists) and `stopAll()`.
- CLI: `npx kdsah-hq passkeys reset`.
- Tests: `testing/test-authenticator.ts` — a software ES256 authenticator producing real WebAuthn
  registration/assertion responses (exported as `@kdsah-hq/daemon/testing` for scenario tests);
  service tests (bound, single-use, no UV, wrong origin, unknown key, second passkey, reset); HTTP tests
  (an "agent" with the local token and a forged passkey cannot approve; agent tokens cannot ask; reset is
  local-only; agents do not start without a passkey); the Phase 0 gate approves with a passkey.
