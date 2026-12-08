# ADR 0077: The redesign's art in the office, at half scale; desks are two tiles wide (redesign R3)

Date: 2026-12-09 · Status: Accepted (the user approved the R1 art) · Amends ADR 0058 (office sprites and
layout)

## Context

R1 drew the people (40×60) and the furniture (desks 64×40, the chair's back, plants) in code. The user
approved them. The office's grid stays 16 world pixels a tile, and at the usual zoom of 2 a world pixel
is two screen pixels.

## Decision

1. **Half scale.** The new art is drawn at half scale in the world (`ART_SCALE`): a person is 20×30 world
   pixels and a desk 32×20. At zoom 2 every art pixel is one screen pixel, so the art's detail shows
   without changing the grid, the pathfinding or the life's timings.
2. **People.** Every agent's 17 frames sit in ONE texture (`render/avatars.ts`), one row per agent.
   - An agent's frames are drawn once, when it first appears.
   - A change of team re-packs the drawn rows into a new texture, and every sprite takes its frame again.
   - The life's frames map to poses (`POSE_OF`).
   - `personAt` places a standing person with its feet on the tile, and a seated one centred on its
     desk.
   - Bubbles and the selection ring use the person's anchor.
3. **Desks** are two tiles wide in the layout (both tiles block walking), so a pod's two desks meet as
   one long shared desk. Each shows two monitors or a laptop, fixed per project and desk
   (`deskKindOf`).
4. **What is cached, and what moves.**
   - Desks with dark screens and the plants are drawn into the cached room, at twice the world's
     resolution so the half-scale art keeps every pixel. They cost one quad, however many there are.
   - A desk at work gets its lit version drawn over it among the people.
   - Each desk's chair back is also among the people. It sits over its seated agent, and is pushed back
     and turned when its agent is away.
   - Depth: a lit desk (row + 8) < the seated agent (seat + 1) < a walker (+ 2) < the chair back (+ 3).
   - Found on CI: one texture per agent and every desk as its own sprite cut a software GPU from 24 fps
     to 13 fps with 20 agents. One people texture and the cached desks bring the batches back to the
     room's atlas and one more texture.
5. **Adaptive resolution (§1.16).**
   - A machine that cannot keep the active rate draws the office with fewer pixels, which the browser
     scales up: one second under 40 fps while active steps the resolution down by a quarter, never below
     half the device's. Five seconds at 57 fps or more steps it back up. Idle never counts.
   - A real GPU keeps every pixel.
   - Found on CI: the larger office (R2) on a software GPU drew 21 fps against the floor of 24. CI's
     own variance is large: the same code gave 13 to 31 fps on Windows.
   - `performance.e2e.ts` now logs the renderer, the draw calls, the page's frame rate and the
     resolution.
6. The old 16-pixel agent frames stay in the atlas for now. Removing them (and moving the rest of the
   room to the new art style) comes with a later part.

## Consequences

- The office shows the approved art with real detail.
- §1.16 is unchanged in shape: one atlas for the room and furniture, plus one small texture per agent
  (20 for a full team).
- `performance.e2e.ts` keeps guarding the frame rate.
