# ADR 0074: The Needs you counter and the Inbox badge pulse when something new waits

Date: 2026-12-08 · Status: Accepted (the user's request, OQ-35) · Adds to §1.15 ("Juice, with restraint")

## Context

§1.15 gives the HUD a "Needs you" counter, the nav an Inbox badge, optional soft sounds and short
micro-animations, but nothing that catches the eye. In the first local run the user missed waiting items
and asked for the counter and the sidebar badge to blink so attention goes there.

## Decision

1. `useAttention(key, count)` (`ui/components/attention.ts`) turns on when a counter's count rises
   since it last showed one. Each counter (`hud:<project>`, `nav:<project>`) keeps its last count
   outside the components, so a screen switch or a Suspense fallback that remounts it does not pulse again
   for items the user was already shown. A counter seen for the first time counts from 0: items already
   waiting when HQ opens are pointed out once.
2. It stays on for `ATTENTION_MS` (3.5 s), from a timer, not from `animationend`, so it always ends.
   Reduced motion switched on, or the count dropping to 0, ends it at once. A rise while it is on does not
   start it again.
3. While on, the element gets `.attention` and `data-attention="on"`:
   - three beats of `4 × --dur-slow`, 3 s in all, under the 5 s after which WCAG 2.2.2 needs a pause
     control;
   - each beat scales the element to 1.12;
   - a 2 px accent ring (a pseudo-element, so the focus ring is never touched) steps out and fades. It is
     a hard edge, with no blur or glow.
4. Used by the HUD's Needs you counter and the nav's Inbox badge. Their accent colour stays as before
   while items wait: the pulse only points at the change.
5. Never under reduced motion: the hook does not turn on (`reducedMotion` from the preferences, which
   follows the OS unless the user chose), and the CSS removes the animation as well.

## Consequences

A new item is noticed without a constant blink. The sound option (§1.15) stays separate. In a
background tab the pulse may run unseen; the accent colour and the count remain.
