# ADR 0062: Telegram behind the Notifier — the bot API client, pairing, updates, actions

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-12 (docs/plans/p3-12-telegram.md)

## Context

§1.18: the user's own bot (BotFather), the token pasted in Settings and kept in the keychain; pairing
with a one-time code, after which only that chat is accepted; long polling (no public URL); the §1.18
"Sent" list, Needs you messages linking to the item in the local UI; inline buttons only for pause /
resume and emergency stop — no approval of any kind from Telegram; per-event toggles and quiet hours
(ADR 0056). §2.2's `NotificationAction` was `{ actionId, decision: "approve" | "deny" }`, which §1.18
forbids.

## Decision

1. **`packages/notify-telegram`** implements the Notifier seam; the daemon wires it (part B). It
   imports `shared` only. Tests use a fake Bot API server (`@kdsah-hq/notify-telegram/testing`); a real
   bot is used only with the user.
2. **The contract.** `Notification` carries the project's name and status, the notification kind
   (`event`, one of the §1.18 toggles) and a `link` (a path in the local UI). `NotificationAction` is
   `pause | resume | emergency-stop` for a project, or `emergency-stop-all` (every project, §2.3) — never
   an approval (§2.2 updated).
3. **The token.** The client builds `…/bot<token>/<method>` and every error it throws, and every line
   the notifier logs, goes through `redact` (tested: refusals, unreachable servers, polling failures).
   The token is read from SecretStore each time (part B) and is never in settings, events or logs; only
   tokens of BotFather's shape are used (`TelegramTokenSchema`), so none holds characters a URL would
   rewrite past `redact`. A new error code, `NOTIFY_FAILED` (HTTP 502), marks a Telegram call that
   failed; a refused or malformed token (401 / 404 from Telegram) is `NOTIFY_FAILED` with a "paste the
   token again" fix — never `UNAUTHORIZED`, which the browser reads as its own session ending. Every
   call has a time limit (the long poll's wait plus 10 s; 15 s otherwise).
4. **Pairing.** `beginPairing` makes a six-letter code from letters that cannot be confused (no 0/O,
   1/I/L), valid ten minutes, held only in memory (never in an event or a log). The first message from
   a private chat that is the code (or `/start <code>`, any case) pairs that chat — never a group, whose
   members would all hold the buttons; the chat id is persisted by the daemon (part B) and only then is
   the code gone. Pairing is refused when no bot is connected or Telegram refuses its token.
5. **Updates.** The update id is read on its own and always acknowledged, odd updates too, so none is
   delivered again; then the envelope (chat id and type). An update from any chat but the paired private
   chat is dropped right there, unparsed — the pairing code while pairing is open is the one exception.
   From the paired chat only button taps are read, and only HQ's own button data (`hq|p|<project>`,
   `hq|r|…`, `hq|e|…` with ids checked against `ProjectIdSchema`, `hq|E`); anything else is skipped. A
   project button whose data would pass Telegram's 64-byte limit is left out; the message still goes.
6. **Polling.** One poller at a time (a restart waits for the previous one; Telegram allows one long
   poll). Before reading from a bot for the first time — at start, or after the token changed — it skips
   whatever is already waiting (`offset -1`), so taps made while HQ was off are never replayed and one
   bot's offset never applies to another. Then `getUpdates` with a 25 s long poll, backing off from 1 s
   to 30 s on errors; idle when there is neither a paired chat nor a pairing open, and pairing wakes it.
   A tap is answered after HQ has carried it out (or says it could not).
7. **Messages.** English text (titles and bodies come from HQ's events, which are English): the
   project, what happened, the body, the local link and, for an Inbox item, that decisions are made
   there with the passkey; buttons Pause (or Resume when paused) and Emergency stop for the project, and
   Stop every project. Plain text (no markup to inject), at most 4000 characters, no link preview. Sent only to the paired chat, only for kinds turned on, never in quiet hours (this
   machine's local time, crossing midnight allowed).

## Consequences

- Part B maps events to notifications, stores the chat id in `settings.json`, adds the pairing routes
  and the Settings section, and runs the actions through the same paths as the UI's buttons.
