# Needs you pulses until the Inbox is opened (ADR 0074 amended, OQ-35)

Status: Done (PR #109, merged 2026-12-08) · Branch: `feat/needs-you-until-seen`

The user's choice after trying #106: the counter and the badge should keep blinking until the user acts,
not stop after three beats. Of the options (until the Inbox is opened, until every item is decided, as
it is), the user chose "until the Inbox is opened".

- `ui/components/attention.ts`: the ids of open items the user has seen in the Inbox, per project,
  shared through `useSyncExternalStore`.
  - `useSeenInInbox` (the Inbox screen) adds them.
  - `useAttention(projectId, openIds)` is on while an open item is unseen.
  - Ids, not counts: a count that reads 0 for a moment while figures load made old items pulse again.
- `ui/index.css`: only the ring (`::after`) pulses, `infinite`, a beat every 2 s. The control no longer
  scales: a moving target is hard to click, and Playwright never sees it as stable.
- `screens/Inbox.tsx`, `shell/Hud.tsx`, `shell/Nav.tsx`.
- Tests:
  - unit: `openItemIds`, `attentionOn`;
  - e2e: the pulse lasts past 5 s and across screens, stops when the Inbox opens, and stays still on the
    way back; never under reduced motion.

Checks: lint, typecheck, unit, build, e2e.
