# ADR 0074: The Needs you counter and the Inbox badge pulse when something new waits

Date: 2026-12-08 · Status: Accepted (the user's request, OQ-35) · Adds to §1.15 ("Juice, with restraint")

## Context

§1.15 gives the HUD a "Needs you" counter, the nav an Inbox badge, optional soft sounds and short
micro-animations, but nothing that catches the eye. In the first local run the user missed waiting items
and asked for the counter and the sidebar badge to blink so attention goes there.

## Decision

1. `useAttention(count)` (`ui/components/attention.ts`) turns on when the count rises — also from 0 when
   a screen opens with items already waiting — and off at the end of its own CSS animation
   (`animationend`, its own element only) or when the count drops to 0.
2. While on, the element gets `.attention` and `data-attention="on"`: three beats of
   `4 × --dur-slow` (about 3 s in all, under the 5 s after which WCAG 2.2.2 needs a pause control). Each
   beat scales the element to 1.12 and shows a 2 px accent ring 3 px out — a hard edge, no blur or glow.
3. Used by the HUD's Needs you counter and the nav's Inbox badge. Their accent colour stays as before
   while items wait: the pulse only points at the change.
4. Never under reduced motion: the hook does not turn on (`reducedMotion` from the preferences, which
   follows the OS unless the user chose), and the CSS removes the animation as well.

## Consequences

A new item is noticed without a constant blink. The sound option (§1.15) stays separate.
