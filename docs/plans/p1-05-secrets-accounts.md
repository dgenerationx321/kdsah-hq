# P1-05 Keychain SecretStore, accounts API, sign-in queue

Spec: full-project.md §1.4 (git token per project or global), §1.5 (`accounts`), §1.6 (accounts and
auth, "Sign in agents" queue), §1.11 (self-hosted GitLab, least-privilege tokens), §2.2 (`SecretStore`),
§2.3 (`POST /api/accounts`); ADR 0007 (account body, `account.signin`), ADR 0010.
Goal: secrets live only in the OS keychain; accounts can be connected and listed; the sign-in queue
has its data. Phase plan: docs/plans/phase-1.md P1-05.
Branch: `feat/p1-secrets-accounts`
Status: In review (autonomous mode)
Stopped at / next step: PR, independent review, CI; then P1-06.

## Design

- `secrets/keychain.ts`: `createKeychainSecretStore` over `@napi-rs/keyring` `AsyncEntry` (service
  `kdsah-hq`, account = the secret ref), loaded lazily; failures become `SECRETS_UNAVAILABLE` with a
  per-OS fix; no file fallback. `createMemorySecretStore` for tests. Both register values for log
  redaction.
- `SecretStore` + `get`/`delete` (ADR 0010).
- global.db migration 3: `accounts.base_url`, `accounts.project_id`.
- `accounts/repository.ts`: connect (keychain first, row second; a failed row write removes the
  secret), list (summaries with `hasSecret`), `secretOf` (HQ internals).
- Routes: `POST /api/accounts` (ADR 0007 body + `projectId`), `GET /api/accounts`,
  `GET /api/projects/:id/signin-queue`.
- Core: `signins` projection and `signinQueue` (CLI-login accounts only, hiring order, a step for an
  old account does not count).
- Tests never touch a developer's keychain: the harness and the test daemon entry use the memory store;
  CI exercises the real keychain on macOS/Windows (`KDSAH_TEST_KEYCHAIN`) and the refusal on bare Linux
  (`KDSAH_TEST_NO_KEYCHAIN`).

## Dependency

`@napi-rs/keyring` 2.1.2 — MIT, prebuilt binaries for macOS/Linux/Windows (x64 and arm64), released
2026-10-19, pinned. Chosen over `keytar` (archived, needs node-gyp).

## Not here

Opening each agent's terminal for sign-in and detecting success (P1-06 session hosts, P1-08/09
adapters); approvals from a paired browser only (P1-17).
