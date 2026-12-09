# ADR 0084: Office v2 props: each room furnished at the redesign's scale (V2)

Date: 2026-12-09 · Status: Accepted (the user's request) · Follows ADR 0083

## Context

V1 gave the rooms 3/4-view walls and floors of their own. Next to the user's reference, the rooms were
still sparse, with small 16 px props.

## Decision

1. **Every room's furniture redrawn at 2x**, like the R1 desks (`sprites/room-props.ts`), shown at half
   scale in the cached room layer:
   - the whiteboard, hung on the wall;
   - the QA test bench, with screens showing checks;
   - server racks with status lights;
   - a bookshelf and a reading desk with a lamp in Review;
   - the user's desk, with two monitors and an inbox tray;
   - the chai counter, with an urn, cups and a jar;
   - the sofa, whose seats join into one sofa of one colour with armrests at its ends;
   - a woven rug and a round clock.
2. **New pieces** (layout kinds):
   - **`meetingTable`** in the war room, with chairs drawn around it. It is four tiles wide and blocks
     walking, and it replaces the war room's rug. The rug's random draw is kept, so plants stay where
     they were. The door side stays free, and a test walks from the door to both whiteboard spots.
   - **`fridge` and `waterCooler`** in the lounge, left of the tile below the door (that tile stays free).
     They block walking.
   - **`wallDecor`** on wall tiles only, never walked on: a chart screen in the war room, a notice board
     in QA, and pictures in Security, Review, on the dev floor and at your desk. The lounge clock moves one tile right, above the free tile, and no hung piece is hidden behind standing furniture (tested). The milestone ticks sit on the board's lower half. A wall
     with decor shows no window or lamp behind it.
3. **Placement** is pure (`render/props.ts`). Floor pieces stand on the bottom of their tiles, centred
   across them. Hung pieces sit on the wall's plaster band.

## Consequences

- Agents' seats, named spots and paths stay as they were. Only the war room's middle and two lounge
  tiles are no longer walkable, and the lounge still has room for the whole team.
- Room name pills now cover parts of the hung art; V3 moves them.
