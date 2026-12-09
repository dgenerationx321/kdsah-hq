# ADR 0085: Office v2 finishing: name pills with icons, shadows and daylight (V3)

Date: 2026-12-09 · Status: Accepted (the user's request) · Follows ADR 0083 and 0084, amends ADR 0078

## Context

After V1 (walls and floors) and V2 (props), two gaps were left. The room name pills sat at each room's
top-left corner and covered the hung art, such as the whiteboard. The rooms also lacked the depth of the
reference: nothing cast a shadow and no light came in.

## Decision

1. **Name pills with icons.**
   - Each labelled room's pill shows a 7 by 7 pixel icon before its name, in the accent colour: a flag
     (war room), a tick (QA), a shield (Security), a magnifier (Review), a screen (dev floor), a tray
     (your desk) and a cup (lounge).
   - The name always says the same as the icon, so the icon is never the only cue.
   - The pill is centred over its room, on the top edge of its wall, above anything hung there.
   - It is still one shared canvas texture in screen space (ADR 0078), and still opens its room's screen
     when clicked.
2. **Shadows.** Standing furniture (desks, plants, benches, racks, shelves, counters, the fridge, the
   cooler, the table, the sofa) casts a soft round shadow across its footprint. The shadows are drawn
   into the cached room layer before the furniture. People already carry their own shadow in their art.
3. **Daylight.** A soft, fading patch of light falls on the floor below each window of the outer north
   wall. The night shade dims it like everything else, and it never moves.

## Consequences

- Office v2 is complete (V1 to V3). Everything static is still one cached texture.
- The pills cost one more shared-texture redraw only when the language changes.
