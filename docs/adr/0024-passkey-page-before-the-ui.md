# ADR 0024: A passkey page before the Phase 3 UI

Date: 2026-12-02 · Status: Accepted (asked and approved by the user 2026-12-02) · Phase plan:
docs/plans/phase-1.md (P1-18)

## Context

Agents start only after a passkey exists (ADR 0011), and a passkey can only be created in a browser
(WebAuthn with user verification). The UI arrives in Phase 3, and the daemon served no page at all, so
the real-account Phase 1 gate run could not start a single agent. The user approved a minimal page.

## Decision

1. The daemon serves one static page, `/passkey` (with `/passkey.js` and `/passkey.css`), under a new
   `public` route mode: no token is needed to load these files, which hold no secret; the host check
   (127.0.0.1 or localhost only) still applies, and every API call still needs a token. Strict headers: a
   CSP allowing only the page's own script, style and API (`default-src 'none'`,
   `frame-ancestors 'none'`), `nosniff`, `X-Frame-Options: DENY`, `no-referrer`, `no-store`.
2. The browser token reaches the page in the URL **fragment** (`#t=…`): a browser never sends it to a
   server, and the page removes it from the address bar at once (the browser's own history may still hold
   the first visit; the token works only until HQ restarts). The page refuses to run unless it was opened
   as localhost, the only origin WebAuthn accepts here. The page uses it for the existing passkey API
   (`/api/passkeys/options`, `/api/passkeys`), so the ADR 0011 rules hold unchanged: the first passkey
   only while no agent runs, later ones only with an existing passkey's approval (from the Phase 3
   screens).
3. `GET /api/browser-link` (local CLI token only) returns `http://localhost:<port>/passkey#t=<token>` —
   localhost because WebAuthn needs a domain. `kdsah-hq passkeys add` starts the OS opener detached, with
   no shell and without waiting for it (`xdg-open` can wait for a new browser to exit):
   `rundll32.exe url.dll,FileProtocolHandler` by its full path under `%SystemRoot%\System32` (a bare name
   would be looked up in the current folder first), `open`, `xdg-open`. Only if the opener cannot be
   started does it print the link on the user's own terminal, with a warning to keep it private.
4. The page: one button, the passkey list, Hindi and English side by side, light and dark from the
   system, keyboard focus visible, no motion; it uses `PublicKeyCredential.parseCreationOptionsFromJSON`
   and `toJSON()` where the browser has them, with a small fallback otherwise.

## Consequences

- A local process with the CLI's token can get the browser link — it could already use the same API with
  that token; WebAuthn user verification is what protects approvals (ADR 0011).
- The Phase 3 UI replaces this page and keeps its route rules.

## Spec sections changed

§1.17 (CLI: `passkeys add`, `passkeys reset`).
