# ADR 0068: `kdsah-hq` opens the browser on the project

Date: 2026-12-07 · Status: Accepted · Found in the user's first local run on Windows (Phase 4)

## Context

§1.4 step 2: a run "registers or opens that folder's project, and opens the browser". The CLI's `open`
command registered the project and started the daemon, then only printed `http://127.0.0.1:7420`. That
address has no browser token (ADR 0024), so the page could only say "This tab has no access key". The
link with the token existed already (`GET /api/browser-link`, local CLI only, used by `passkeys add`).

## Decision

1. After registering, `open` asks the daemon for the browser link and for `firstRun`
   (`GET /api/setup/state`), and opens `http://localhost:<port>/setup?project=<id>#t=<token>` on a first
   run, otherwise `http://localhost:<port>/p/<id>#t=<token>`. localhost, as for passkeys (WebAuthn needs a
   domain, ADR 0011); the token stays in the fragment, which the browser never sends.
2. Same opener as `passkeys add`: no shell, full path of `rundll32.exe` on Windows. When no browser can be
   started, the link is printed on the user's own terminal with the "keep it private" note.
3. `KDSAH_HQ_BROWSER=none` turns the browser off (scripts, CI, a machine with no screen): nothing is
   opened and no link is printed. The scenario tests set it.

## Consequences

The first run lands in the setup wizard for the folder the user ran it in. No new route, no new secret
surface: the token is shown only where `passkeys add` already showed it.
