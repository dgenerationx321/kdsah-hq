# ADR 0074: The Needs you counter and the Inbox badge pulse when something new waits

Date: 2026-12-08 · Status: Accepted (the user's request, OQ-35) · Adds to §1.15 ("Juice, with restraint")

## Context

§1.15 gives the HUD a "Needs you" counter, the nav an Inbox badge, optional soft sounds and short
micro-animations, but nothing that catches the eye. In the first local run the user missed waiting items
and asked for the counter and the sidebar badge to blink so attention goes there.

## Decision

Amended 2026-12-08, the user's choice: the pulse runs until the user opens the Inbox. The first version
pulsed three beats and stopped, and the user found it too easy to miss.

1. `useAttention(projectId, openIds)` (`ui/components/attention.ts`) is on while an open Needs you item
   has not been seen. "Seen" means the item was open while the user had the Inbox open
   (`useSeenInInbox`), so a new item arriving while the Inbox is open is seen at once.
   - Seen items are kept by id, per project, outside the components. The HUD and the nav agree, a remount
     changes nothing, and a count that reads 0 for a moment while figures load cannot make old items look
     new.
   - A reload starts empty, so items still waiting are pointed out again.
   - Opening the Inbox marks every open item, whatever its filter shows (the user chose "until the Inbox
     is opened"). A deep link to a resolved item stops the pulse too.
2. While on, the element gets `.attention` and `data-attention="on"`: a slow beat every 2 s
   (`8 × --dur-slow`), repeated: a 2 px accent ring (a pseudo-element) steps out and fades (transform and opacity only, so the compositor runs it). The control
   itself never moves: a moving target is harder to click, and the focus ring is never touched. It is a
   hard edge, with no blur or glow.
3. WCAG 2.2.2 requires a way to stop anything that blinks for more than 5 s. Here there are two: opening
   the Inbox, and reduced motion (the preference switch, or the OS setting).
4. Used by the HUD's Needs you counter and the nav's Inbox badge. Their accent colour stays as before while
   items wait.
5. Never under reduced motion: the hook is off, and the CSS removes the animation as well.

## Consequences

A new item keeps drawing the eye until the user looks. The sound option (§1.15) stays separate. In a
background tab the pulse may run unseen; the accent colour and the count remain.
