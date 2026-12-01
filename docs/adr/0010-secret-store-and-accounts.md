# ADR 0010: SecretStore reads, accounts API and the sign-in queue

Date: 2026-12-01 · Status: Accepted · Phase plan: docs/plans/phase-1.md (P1-05)

## Context

- §2.2's `SecretStore` has `put` and `has` only ("values never read back into the UI"). HQ itself must
  read secrets back to use them: the Lite git credential helper (P1-11), provider calls (P1-13/14)
  and setting sbx secrets (P1-12).
- §1.4 allows a git token per project or one global token, and §1.11 supports self-hosted GitLab with a
  base URL; the §1.5 `accounts` table has no column for either.
- §2.3 lists `POST /api/accounts`; Settings also needs to list accounts, and §1.6's "Sign in agents"
  queue needs a source.
- §1.6 says secrets live in the OS keychain; there must be no silent plaintext fallback.

## Decision

1. `SecretStore` gains `get(ref)` and `delete(ref)`. `get` is for HQ internals only; no route returns a
   value, and every value read or written is added to the log redaction registry.
2. The default store is the OS keychain via `@napi-rs/keyring` (MIT, prebuilt per OS), loaded on first
   use. Without a keychain (e.g. bare Linux without a Secret Service) storing fails with
   `SECRETS_UNAVAILABLE` and a per-OS fix — never a file fallback. Tests use an in-memory store; the
   real keychain is exercised only in CI (`KDSAH_TEST_KEYCHAIN`), never on a developer machine.
   On Linux the Secret Service is required explicitly: the library's silent fallback to the kernel keyring
   (in memory, lost on reboot) is switched off. Every keychain call times out after 10 s. A secret is
   8–1024 characters (the redaction minimum; what every OS keychain can hold).
3. global.db migration 3 adds `accounts.base_url` (self-hosted GitLab) and `accounts.project_id` (a
   fine-grained token for one project). `POST /api/accounts` accepts both; `GET /api/accounts` lists
   summaries (`hasSecret`, never the secret).
4. A `signins` projection (from ADR 0007's `account.signin`) and `GET /api/projects/:id/signin-queue`
   list active agents whose account is a CLI login (Claude subscription, ChatGPT sign-in) that is not
   done, in hiring order. Opening each terminal and detecting success come with the session hosts
   (P1-06) and the CLI adapters (P1-08/09).

## Consequences

- A secret has exactly one home (the keychain or sbx's store); global.db keeps only `secret_ref`.
- Approving or connecting from the UI will need the paired browser session (P1-17, OQ-13).

## Spec sections changed

§1.5 (`accounts.project_id`), §2.2 (`SecretStore`), §2.3 (`GET /api/accounts`, sign-in queue route).
