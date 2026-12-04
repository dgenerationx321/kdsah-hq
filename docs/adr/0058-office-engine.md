# ADR 0058: The office engine — layout rules, determinism, procedural sprites, paths off the render path

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-10 (docs/plans/p3-10-office-engine.md)

## Context

§1.15 names the office's rooms and asks for original top-down pixel art, drawn procedurally or from
licensed sheets. §1.16 asks for one texture atlas, cached static layers, culling, pooling, a lower idle
frame rate and A\* computed off the render path. phase-3.md P3-10 adds: rooms sized by team size,
deterministic per project, sprites per role with variants, A\* in a Web Worker. Nothing fixes the grid,
how rooms are arranged, how "deterministic" is reached, or the sprite format.

## Decision

1. **`packages/office`** holds the engine. Part A is pure TypeScript (no PixiJS, no DOM use), tested in
   Node; part B adds the PixiJS renderer. It imports `shared` only (§2.2).
2. **A fixed plan, sized by the team.** 16 px tiles. Along the top: war room (whiteboard), QA lab,
   Security room, Review desk, each opening onto a corridor whose belt runs left to right through the
   QA → Security → Review gates and leaves through the east wall to `main`. Below: the dev floor (pods of
   four desks; seats face up at their desks; two to six pods, up to 24 desks for 20 agents and the lead),
   the user's desk with the inbox, and the chai lounge (counter, clock, sofa seats). The office grows in
   height with the pods; the top band sets a minimum width.
3. **Deterministic per project.** A PRNG (FNV-1a of the project id into mulberry32) chooses only decor:
   rug colours, plant corners and kinds, desk and shelf variants. The same id and size give the same
   office; another project keeps the plan and changes the decor. Plants never stand next to a door or a
   spot, and a test walks from the front door to every seat and spot for several seeds and sizes.
4. **Paths.** A\* on the walkability grid, 4-neighbour steps, Manhattan heuristic, binary heap with
   insertion-order ties (deterministic). `createPathfinder` sends the grid to a worker once and asks by
   id; with no worker, a failed one, or one that cannot start, it answers on the same thread, so callers
   never depend on the worker. The worker entry (`@kdsah-hq/office/path-worker`) is bundled by the UI.
5. **Sprites.** Original art written in code as rows of palette letters (16 × 16 frames). Agents are
   composed per role and variant: skin and hair from the variant (three per role), shirt, shade and an
   accessory colour per role, and role marks (lead headset, PM clipboard, frontend shirt pattern, backend
   headphones, QA magnifier, security badge, reviewer glasses), so roles differ by shape, not only
   colour. Frames: standing and two steps facing down, up and side (left is drawn mirrored), and two
   typing frames from behind. Floors, walls, belt, gates (off / amber / green / red), whiteboard,
   benches, rugs, the `main` sign and the cost meter (ok / hot) are drawn by small functions.
6. **One atlas.** Every image is shelf-packed (tallest first, ties by name) into a 512 px wide RGBA
   buffer, height rounded up to a power of two, with a 1 px transparent gutter; the renderer uploads it
   once as one texture.
7. **The office keeps its own palette** in both themes (pixel art reads the same); the page around the
   canvas follows the theme tokens. Day and night lighting is P3-11.

## Consequences

- Part B renders the layout and atlas with PixiJS; P3-11 drives it from events.
- More rooms, isometric art or licensed sheets later replace parts of this package without touching
  the UI's data path.
