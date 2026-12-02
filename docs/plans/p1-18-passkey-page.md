# P1-18 Passkey page before the UI

Spec: full-project.md §1.13, §1.17 (CLI); ADR 0011, ADR 0024.
Goal: the user can add the first passkey without the Phase 3 UI, so the real-account gate run can start
agents. Asked and approved by the user 2026-12-02.
Branch: `feat/p1-passkey-page`
Status: In progress (autonomous mode)
Stopped at / next step: PR, independent review, CI green; then real-account run 1 with the user.

## Design (ADR 0024)

- `http/pages/passkey-page.ts` (HTML, CSS, JS) and `http/routes/passkey-page.ts` (`public` asset
  routes with strict headers; `GET /api/browser-link` for the local CLI).
- `auth.ts`: the `public` route mode (host check only).
- CLI: `passkeys add` opens the link without a shell (`commands/browser.ts`); prints it only if no
  browser opened.

## Tests

- Page assets served without a token, strict headers, no token inside, host check holds, API still needs
  a token; the script parses.
- `/api/browser-link`: local CLI only; localhost URL with the token in the fragment.
- A registration with the token from the link (test authenticator) creates the first passkey.
- CLI: opens the link (not printed); prints it with a warning when no browser opened; args.
