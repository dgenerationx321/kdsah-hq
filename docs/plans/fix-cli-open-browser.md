# Fix: `kdsah-hq` opens the browser (ADR 0068)

Status: Done (PR #99, merged 2026-12-07) · Branch: `fix/cli-open-browser`

Found in the user's first local run (Windows): `kdsah-hq` started the daemon and printed
`http://127.0.0.1:7420`, but opened no browser, and that address has no token ("This tab has no access
key"). §1.4 step 2 says the run opens the browser.

- `packages/cli/src/main.ts`: `open` fetches `/api/browser-link` and `/api/setup/state`, opens the setup
  wizard for the project on a first run, otherwise the project; prints the link only if no browser opened.
  `projectLink()` builds the URL. `noBrowser` (from `KDSAH_HQ_BROWSER=none` in `bin.ts`).
- `packages/cli/src/open-browser.test.ts`: first run → `/setup?project=<id>#t=`, link printed only on
  failure, nothing with the switch off.
- Scenario tests that run the real CLI set `KDSAH_HQ_BROWSER=none`.

Checks: lint, typecheck, unit, scenario.
