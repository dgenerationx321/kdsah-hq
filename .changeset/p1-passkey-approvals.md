---
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
"@kdsah-hq/cli": minor
---

Passkey approvals (ADR 0011): every approval point needs a WebAuthn confirmation with user
verification for exactly that decision; agents start only once a passkey exists; `npx kdsah-hq
passkeys reset` stops every agent before removing passkeys.
