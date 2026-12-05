# ADR 0063: Telegram in the daemon — which bot, which chat, what is sent, what the buttons do

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-12 (docs/plans/p3-12-telegram.md)

## Context

ADR 0062 built `packages/notify-telegram` behind the Notifier seam. §1.18 leaves the daemon side
open: which connected bot is used when there could be several, where the paired chat lives, how events
become the §1.18 "Sent" list, how the buttons reach pause / resume / emergency stop, which routes the
UI uses, and where "a link that opens the item" points.

## Decision

1. **The bot** is the newest machine-wide `telegram` / `bot_token` account whose token is stored
   (`AccountRepository.latestWithSecret`, global.db only; a Telegram account cannot be tied to one
   project). Connecting another bot replaces it, and it must
   be paired again. The token comes from SecretStore once per account id and is kept in memory (a
   keychain read is slow and may prompt; this refines ADR 0062 §3 "each time"); it is added to the log
   redaction registry when read. A failed read is not kept: it is tried again after 30 s, and the status
   still says a bot is connected (so the user is not asked for the token again). `ConnectAccountSchema` refuses a Telegram secret that is not shaped like
   a BotFather token (`TelegramTokenSchema`, moved to `shared`), so a typo never reaches the keychain.
2. **The paired chat** is in this machine's `~/.kdsah-hq/settings.json` as
   `telegram: { accountId, chatId, botUsername? }` — never the token. A pairing made through another bot
   account does not count. Unpairing removes the key (`updateMachineSettings` now removes a key set to
   undefined) and restarts the poll. Before a button runs, the notifier reads the paired chat and the
   bot again: a tap from a chat unpaired (or a bot replaced) while a long poll waited is dropped. A
   pairing code belongs to the bot it was opened for, and the chat is saved for the account whose poll
   received the code.
3. **What is sent** (`notify/map.ts`, unit-tested): `action.created` → Needs you, except an escalation,
   which is "gate failed" or, when its `ref` starts with `watchdog:`, "watchdog"; a budget Inbox item is
   not sent twice (the budget warning carries it); `milestone.completed`; `budget.warning` (80 % and
   100 %); `ratelimit.paused`. Only live events are sent — the service subscribes to each project's event
   store as its runtime opens (`ProjectRegistry.onOpen`; a new project opens as it is registered, so
   its first events are not missed), never replaying history; other event types are skipped before
   anything is read. Toggles and quiet hours are
   ADR 0056's, applied by the notifier.
4. **Links** are `http://localhost:<port>` plus a UI path. A Needs you item links to
   `/p/<id>/inbox#<actionId>`: the Inbox opens that item (showing resolved items too if it is already
   decided) and focuses it, where the passkey confirms it (§1.18). Other kinds link to their screen
   (Plan, Cost, Team).
5. **Buttons run the UI's code.** Pause, resume and emergency stop moved to `projects/control.ts`; the
   HTTP routes and the Telegram listener both call it, so a spent budget refuses a resume from Telegram
   exactly as in the browser, and an emergency stop is recorded the same way.
6. **Routes** (browser and CLI tokens only, like every `/api` route): `GET /api/telegram` →
   `{ connected, paired, pairingOpen, botUsername? }`; `POST /api/telegram/pairing` → the one-time code
   (`NOTIFY_FAILED` when no bot is connected or Telegram refuses the token);
   `DELETE /api/telegram/pairing` → unpair. The token is connected through `POST /api/accounts` and is never
   returned.
7. **Settings → Telegram** (its own panel, above This computer): a password field for the token (read
   from the input, cleared at once, checked against `TelegramTokenSchema` in the page), the pairing code
   with a `t.me/<bot>?start=<code>` link, polling the status until paired or expired, Unpair, and "Use
   another bot". English and Hindi.
8. **Tests** use the fake Bot API only: daemon tests (connect, pair, a live Inbox item with its buttons,
   pause from Telegram, emergency stop, another chat ignored, unpair) and a browser test through the
   fake's test-only routes (`/test/write`, `/test/sent`). `StartDaemonOptions.telegram` points a daemon
   at the fake.

## Consequences

- A real bot is tried only with the user (phase-3.md P3-12).
- Notifications stop while the daemon is off (§1.18); taps made meanwhile are skipped, never replayed
  (ADR 0062).
- The wizard's optional Telegram step (§1.17 step 6, P3-13) reuses these routes and this panel.
