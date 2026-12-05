# P3-12 Telegram

Spec: full-project.md §1.18 (Telegram), §2.2 (Notifier), §2.3 (`POST /api/accounts`, emergency stop
from Telegram), ADR 0010 (SecretStore), ADR 0056 (notification choices), ADR 0011 (no approval outside
the passkey); docs/plans/phase-3.md P3-12.
Branch: `feat/p3-telegram` (part A), `feat/p3-telegram-wiring` (part B)
Status: In progress
Stopped at / next step: part A (the package) in review; then part B.

Two PRs:

- **A — the package** (`packages/notify-telegram`, ADR 0062): the Bot API client with the token
  redacted from every error and log line, pairing with a one-time code, update reading that drops other
  chats before parsing, long polling with back-off, message formatting with a local link and only pause /
  resume and emergency-stop buttons, per-event toggles and quiet hours; a fake Bot API server for tests.
- **B — the wiring:** the daemon maps the §1.18 list to notifications (Needs you items, milestone done,
  gate failures after max rounds, budget warnings, rate-limit pauses, watchdog escalations), keeps the
  paired chat in `settings.json`, starts the notifier when a bot token is connected (`POST
/api/accounts`, `telegram:bot_token`), routes for pairing status / start / unpair, and runs the
  buttons through the same pause / resume / emergency-stop paths as the UI; Settings → This computer gets
  the bot token field, the pairing code and the paired state.

## Tests (A)

- `telegram.test.ts` against the fake Bot API: redaction (refusal, unreachable, polling failure), other
  chats dropped, pairing (case, `/start`), only HQ's buttons read, messages (link without a token,
  buttons, no approval), quiet hours across midnight, toggles, sending only when paired, polling
  recovers after a failure.

## Tests (B)

Added with part B.
