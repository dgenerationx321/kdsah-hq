# ADR 0078: Room labels, name tags, hover and the office view (redesign R3b)

Date: 2026-12-09 · Status: Accepted (the user's redesign) · Adds to ADR 0061 (labels over the canvas)

## Context

The user's reference shows labelled rooms and a name tag over every person, and they asked for full
interactivity. ADR 0061 already shows the name of the agent under the pointer and of the selected one as
DOM labels over the canvas.

## Decision

1. **Name tags over every agent** (`render/tags.ts`).
   - Each tag holds the agent's name and its status as a glyph: ● working, ○ idle, ! needs you,
     ? stuck, ‖ paused, – away, … starting. Under it runs a thin edge in the status colour: mint,
     marigold, coral or muted. The status is never shown by colour alone (`tagStatusOf`, `TAG_LOOK`).
   - Tags are drawn in screen space, above the world, so the text stays crisp at any zoom. They follow
     the heads every frame.
   - Every tag and room label is drawn once with the browser's own text, so Hindi shapes correctly,
     into ONE texture at twice its size. That texture is redrawn only when a name, a status or a label
     changes. A software GPU pays for every texture a frame samples (found on CI in R3a); 20 text
     objects would be 20 textures.
   - Statuses come from the page (`setStatuses`), so a status change never rebuilds the team.
2. **Room labels** for every room but the corridor. They are in the user's language (`setRoomLabels`,
   new strings in English and Hindi) and sit on the wall above the room's top-left corner. A click opens
   the room's screen:
   - war room → Plan;
   - the gate rooms → PRs and gates;
   - dev floor and chai lounge → Team;
   - your desk → Inbox.
3. **Hover.** The existing label for the agent under the pointer adds the task the agent works on
   (`M2-T01 Product grid…`). It sits above the canvas tag and is cut short when long. The tags are
   drawn again once the UI's web font has loaded.
4. **The view.** The wheel scrolls the page as usual. Ctrl + wheel, or a trackpad pinch, zooms around the pointer in proportion to the turn, from the fitted office to 4×. While dragging, the cursor shows a closed hand. A drag pans, clamped
   so the office stays in view, and a drag never counts as a click on an agent or a label. The buttons
   are − (zoom out), "Whole office" and + (zoom in). With the office canvas focused: + and − zoom, 0
   shows the whole office, and the arrows move the view. Space and Tab keep their meaning there (ADR
   0050).
5. For tests and pointing, `stats()` reports `rooms` (each label's centre) and `zoom`. The page puts
   them on `data-rooms` and `data-zoom`.

## Consequences

- Who is who and what each does is readable at a glance.
- Rooms lead to their screens.
- A large office can be inspected closely.
- Text cost: one texture for every tag and label, redrawn only when one of them changes.
