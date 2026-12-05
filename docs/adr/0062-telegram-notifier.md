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
   `pause | resume | emergency-stop` for a project — never an approval (§2.2 updated).
3. **The token.** The client builds `…/bot<token>/<method>` and every error it throws, and every line
   the notifier logs, goes through `redact` (tested: refusals, unreachable servers, polling failures).
   The token is read from SecretStore each time (part B) and is never in settings, events or logs. A new
   error code, `NOTIFY_FAILED`, marks a Telegram call that failed; a refused token is `UNAUTHORIZED`
   with a fix.
4. **Pairing.** `beginPairing` makes a six-letter code from letters that cannot be confused (no 0/O,
   1/I/L), valid ten minutes, held only in memory (never in an event or a log). The first message from
   any chat that is the code (or `/start <code>`, any case) pairs that chat; the chat id is persisted by
   the daemon (part B); the code is gone.
5. **Updates.** Only the envelope (update id, chat id) is read first. An update from any chat but the
   paired one is dropped right there, unparsed — the pairing code while pairing is open is the one
   exception. From the paired chat only button taps are read, and only HQ's own button data
   (`hq|p|<project>`, `hq|r|…`, `hq|e|…`, project ids checked); anything else is skipped.
6. **Polling.** `getUpdates` with a 25 s long poll, offset moved past every update read, backing off
   from 1 s to 30 s on errors; it waits idle when there is neither a paired chat nor a pairing open, and
   pairing wakes it.
7. **Messages.** English text (titles and bodies come from HQ's events, which are English): the
   project, what happened, the body, the local link and, for an Inbox item, that decisions are made
   there with the passkey; two buttons — Pause (or Resume when paused) and Emergency stop. Plain text,
   no web preview. Sent only to the paired chat, only for kinds turned on, never in quiet hours (this
   machine's local time, crossing midnight allowed).

## Consequences

- Part B maps events to notifications, stores the chat id in `settings.json`, adds the pairing routes
  and the Settings section, and runs the actions through the same paths as the UI's buttons.
