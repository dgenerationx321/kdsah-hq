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
2. **People.** Each agent has one sheet of its 17 frames (`render/avatars.ts`).
   - The sheet is built when the agent first appears, and freed when it is gone. Its look comes from the
     agent's id and its role's outfit.
   - The life's frames map to poses (`POSE_OF`).
   - `personAt` places a standing person with its feet on the tile, and a seated one centred on its
     desk.
   - Bubbles and the selection ring keep the old 16-pixel anchor (bubbles are raised 10 px for the
     taller heads).
3. **Desks** are two tiles wide in the layout (both tiles block walking), so a pod's two desks meet as
   one long shared desk. Each desk is drawn with its screens on or off. It shows two monitors or a
   laptop, fixed per project and desk (`deskKindOf`). The old monitor sprites are gone.
4. **Furniture among the people.** Desks, chairs and plants leave the cached room texture and are drawn
   among the people, so depth sorts them: the desk (row + 8) < the seated agent (seat + 1) < a walker
   (+ 2) < the chair's back (+ 3). A seated agent is in front of its desk and behind its chair.
5. The old 16-pixel agent frames stay in the atlas for now. Removing them (and moving the rest of the
   room to the new art style) comes with a later part.

## Consequences

- The office shows the approved art with real detail.
- §1.16 is unchanged in shape: one atlas for the room and furniture, plus one small texture per agent
  (20 for a full team).
- `performance.e2e.ts` keeps guarding the frame rate.
