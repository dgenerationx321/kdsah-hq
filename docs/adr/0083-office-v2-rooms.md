# ADR 0083: Office v2: walls in 3/4 view and a floor for each room (V1)

Date: 2026-12-09 · Status: Accepted (the user's request) · Adds to §1.15 (Office screen) and ADR 0077

## Context

After the redesign (R1 to R6) the user said that only the avatars had changed. Next to the reference
image they gave, the rooms still looked flat and empty: thin flat walls, two-tone checker floors, and
small props.

The user chose:

- the reference's style in our own colours, with no purple, in light and dark;
- the spec's seven rooms, with no game or chill zone.

## Decision

1. **Room art at twice the scale.** New art is drawn in code at 32 px a tile, like the R1 furniture, and
   shown at half scale in the cached room layer (`sprites/room-art.ts`). Nothing is copied from the
   image.
2. **Walls in 3/4 view.**
   - A wall with floor in front of it shows a face 1.5 tiles tall: a dark cap edge, plaster, a light
     rail, a panelled lower band and a skirting.
   - The face reaches half a tile into the floor row in front. People walk in front of it, and props on
     the north rows stand against it.
   - The lower band takes the colour of the room it faces: teal for the war room and the dev floor, mint
     for QA, slate for Security and the corridor, wood for Review and the lounge, clay for your desk.
   - The outer north wall has windows, and inner walls have a lamp now and then.
   - A wall with more wall in front shows its cap, with a light edge where it meets a floor at its side.
3. **A floor for each room.**
   - Teal carpet in the war room, light lab tiles in QA, cooler tiles in Security, walnut in Review.
   - Stone slabs in the corridor, oak planks on the dev floor, a clay carpet at your desk, honey planks
     in the lounge.
   - Each tile is one of four variants chosen by position, so the same project looks the same on every
     machine.
4. **Doorways and shadow.** Doors get a threshold between jambs. Walls cast a soft shadow on the floor
   below their face and beside them.
5. **What stays.**
   - The layout, seats, paths and the belt keep their old art and behaviour.
   - Everything is drawn once into the cached room texture, so a frame still costs one quad for the room.
   - The old 16 px floor and wall tiles are removed.
   - Pixel art keeps its colours in both themes (the night shade still applies).

## Consequences

- The rooms read as rooms. Props per room (V2), then name pills, bubbles and light (V3), follow on the
  same art scale.
- The atlas gains about seventy 32 px frames, well inside its limits.
