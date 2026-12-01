# P1-17 Passkey approvals

Spec: full-project.md §1.6 (agent identity), §1.9 (approval points), §1.13 (threat model), §2.3;
OQ-13 (decided by the user: passkey approvals), ADR 0009 (guard limits), ADR 0011.
Goal: no agent can approve its own work, even one that reads every file HQ writes.
Branch: `feat/p1-passkey-approvals`
Status: In review (autonomous mode)
Stopped at / next step: review fixes done (below); CI, merge, then P1-06.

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

## Review fixes (independent security review, user decisions)

The user chose an honest Lite mode with a tamper alarm, and Telegram notifying only (OQ-13, ADR 0011).

- Reset runs in each project's queue, marks every agent offline with a fresh token hash (old tokens
  stop working); `startAgentNow` checks for a passkey again right before the session starts.
- "Is an agent alive" comes from the session hosts (`supervisor.agentsAlive()`), failing safe.
- Per-request registration slots (`registrationId`); `register` re-checks the rule.
- Bindings cover a canonical payload hash and the checked PR head (`approvals/binding.ts`); the merge
  is refused if the head moved; options are issued only for an open item; one challenge per decision.
- Tamper alarm: passkeys pinned in memory; any change outside HQ freezes every approval (`FORBIDDEN`,
  fix: `passkeys reset`).
- Daemon started with `--disable-sigusr1`; stderr warning if an inspector is open.
- No `as never` casts; registration response validated with zod; verify failures debug-logged; CLI
  message correct when no agents were running.
- Docs: ADR 0011 consequences rewritten honestly; §1.6 trust row, §1.13, §1.18 and §2.3 (actions are
  UI-only) updated.

## Second review (fresh-context re-review of the fixes)

- Reset removes passkeys before stopping agents; stops revoke first, then kill; failures are reported
  (`stopFailed`, CLI exits 1).
- A start refused at its last check (or failing to provision/start) revokes the token it minted.
- Register re-checks the rule after the verification await; registrations capped (32).
- Verification uses the pinned public key; corrupt `transports` no longer crashes; no challenge
  without a passkey; the decision is checked against the item's kind before the confirmation is spent.
- ADR 0011 now states the alarm covers changes while the daemon runs, and lists the restart and
  detached-process-after-reset cases under what Lite does not stop.
- Tests: moved PR head (route and supervisor), refused start leaves no valid token, reset order,
  public-key swap, corrupt transports, registration cap.
