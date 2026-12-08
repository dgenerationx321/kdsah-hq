# Needs you draws the eye: the counter and the Inbox badge pulse (ADR 0074, OQ-35)

Status: Done (PR #106, merged 2026-12-08) · Branch: `feat/needs-you-attention`

The user's request in the first local run: when something needs them, the "Needs you" counter and the
sidebar badge should blink so attention goes there.

- `ui/components/attention.ts`: `useAttention(key, count)` — on when the counter's count rises since it last showed one (kept per counter, so remounts do not pulse again), off after 3.5 s (timer), at 0 or under reduced motion.
- `ui/index.css`: `.attention` — three beats (`4 × --dur-slow` each), scale and a hard accent ring, no
  glow; removed under reduced motion (`data-motion` and the OS media query).
- `shell/Hud.tsx` (Needs you counter) and `shell/Nav.tsx` (Inbox badge, `data-testid="nav-inbox-count"`).
- Unit: `attentionRose`. e2e (`shell.e2e.ts`): both pulse on a screen with waiting items, then stop within
  5 s; another screen does not pulse them again; never under reduced motion.
- Review fixes: per-counter memory (remounts pulsed again), a timer instead of `animationend` (could stay
  on), the ring as a pseudo-element (the keyframes hid the focus ring), the e2e wait set up before load.

Checks: lint, typecheck, unit, build, e2e.
