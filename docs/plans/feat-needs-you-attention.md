# Needs you draws the eye: the counter and the Inbox badge pulse (ADR 0074, OQ-35)

Status: In progress · Branch: `feat/needs-you-attention`

The user's request in the first local run: when something needs them, the "Needs you" counter and the
sidebar badge should blink so attention goes there.

- `ui/components/attention.ts`: `useAttention(count)` — on when the count rises, off at the end of its own
  animation or at 0; never under reduced motion.
- `ui/index.css`: `.attention` — three beats (`4 × --dur-slow` each), scale and a hard accent ring, no
  glow; removed under reduced motion (`data-motion` and the OS media query).
- `shell/Hud.tsx` (Needs you counter) and `shell/Nav.tsx` (Inbox badge, `data-testid="nav-inbox-count"`).
- e2e (`shell.e2e.ts`): both pulse on a screen with waiting items, then stop within 5 s; never under
  reduced motion.

Checks: lint, typecheck, unit, build, e2e.
