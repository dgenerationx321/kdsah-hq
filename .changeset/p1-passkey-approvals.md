---
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/cli": minor
---

Passkey approvals (ADR 0011): every approval point needs a WebAuthn confirmation with user
verification for exactly that decision, its payload and (for a merge) the PR head; agents start only
once a passkey exists; a passkey list changed outside HQ freezes every approval; `npx kdsah-hq
passkeys reset` stops every agent and revokes its token before removing passkeys; the daemon starts
with `--disable-sigusr1`.
