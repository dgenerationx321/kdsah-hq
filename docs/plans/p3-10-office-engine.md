# P3-10 Office engine

Spec: full-project.md §1.15 (office: top-down pixel art, original, procedural; the rooms), §1.16 (office
budgets: PixiJS, one atlas, static layers cached, culling, pooling, idle frame rate, background tabs, A\*
off the render path), §1.20 (`packages/office`, PixiJS v8), §2.1 (agent states have office looks — P3-11),
§2.2 (`office` imports `shared` and pure `core`); docs/plans/phase-3.md P3-10.
Branch: `feat/p3-office-engine` (part A), `feat/p3-office-render` (part B)
Status: In progress
Stopped at / next step: part A merged (PR #82); part B (renderer, Office screen) in review.

Two PRs:

- **A — the pure engine** (`packages/office`, no PixiJS yet): deterministic layout generator, A\* with a
  worker protocol, procedural sprites drawn into one RGBA atlas. All unit-tested in Node.
- **B — the renderer and the Office screen:** PixiJS 8.23.0 (MIT) application, the atlas as one texture,
  the static layer drawn once and cached, agents pooled and culled, frame pacing (60 fps while something
  moves, ≤ 30 fps idle, stopped in a background tab), A\* in a Web Worker; `/p/:id` (Office) shows the
  project's office with its team at their desks; e2e with screenshots and a frame-rate check.

P3-11 drives it from events (§1.15 table, §2.1 looks), adds the drawer on click, the HUD overlay and
makes the office the default view.

## Design (A)

### Layout (`layout/`)

- `generateLayout({ seed, desks })` → `Layout`: a tile grid (16 px tiles) with every §1.15 room — war room
  (whiteboard with PRD and milestones), QA lab, Security room, Review desk along the top; the PR conveyor
  along the corridor below them, passing the QA → Security → Review gates and leaving through `main`;
  the dev floor (desk pods of four, as many as the team needs, at least two pods), the user's desk with
  its inbox (next to the dev floor), and the chai lounge.
- Sized by team size (desks = team size rounded up to pods of four, capped at the 20-agent budget plus
  the lead); deterministic per project: a seeded PRNG (FNV-1a of the project id → mulberry32) picks
  decor (plants, rugs, shelf variants, which desks get a plant); the same seed and size give the same
  layout.
- Output: tiles (floor kind per tile), walls, doors, furniture with kind / position / variant, desks
  (seat tile and facing), named spots (door, whiteboard, inbox, lounge seats, each gate, `main`), the
  belt path, and a walkability grid.
- Invariants tested: every room present and inside the grid, rooms do not overlap, every desk seat,
  lounge seat and spot is reachable from the door, enough desks for the team, determinism, a different
  seed changes decor only.

### Paths (`path/`)

- A\* on the walkability grid: 4-neighbour moves, Manhattan heuristic, a binary heap, ties broken by
  insertion order (deterministic). Returns the tile path or `null`.
- `createPathfinder({ worker? })`: posts the grid once, then `{ id, from, to }` queries; answers come
  back by id. Without a worker (Node, tests, a failed worker) it computes on the same thread, so callers
  never depend on the worker. The worker module (`path/worker.ts`) is a separate entry the UI bundles.

### Sprites (`sprites/`)

- Original pixel art written as palette-letter rows in code (no binary art, §1.15 "drawn procedurally"):
  agents 16×16 per frame, built from body parts — skin and hair from the variant, shirt colour and an
  accessory per role (lead headset, PM clipboard, frontend/backend shirt patterns, QA magnifier,
  security badge, reviewer glasses); frames: standing and two walking steps facing down, up and side
  (left is the side frame mirrored at draw time) and two typing frames seen from behind.
- Furniture and props: floor and wall tiles, desk, chair, monitor (off / on), plant, whiteboard, sofa,
  chai counter, shelf, test bench, server rack, review lectern, belt segment, gate arch (amber / green /
  red lamp), parcel, inbox tray, door, `main` sign, wall cost meter, "!" bubble.
- `buildAtlas()` packs every frame into one RGBA buffer (shelf packing, power-of-two width, 1 px gutter)
  and returns frame rectangles by name. Pure: tested for no overlaps, every frame present, every art
  letter a known colour, and a frame for every piece of furniture any office uses.

## Design (B)

ADR 0059. `packages/office/src/render` (own tsconfig with DOM types) with PixiJS 8.23.0: the atlas as
one nearest-neighbour texture; the static room in one `cacheAsTexture` container; monitors and pooled,
depth-sorted, culled agent sprites; 60 fps while someone walks, 30 idle, stopped in a hidden tab (frames
counted, not the display rate); `walk` via the A* worker, instant with reduced motion; desks kept per
agent in hiring order. `pixi.js/unsafe-eval` keeps it under the CSP; PixiJS's accessibility overlay is
off (the page owns Tab; the team is listed for screen readers). The Office screen (`/p/:id`) loads the
renderer and worker as lazy chunks and replaces the placeholder; without WebGL it points to Home.

Tests (B): `render/plan.test.ts` (zoom, desks, walking, looks); `tests/e2e/office.e2e.ts` (WebGL draws
the room under the CSP with no page errors, the team in the screen-reader list, idle cap 30 fps and a
hidden tab stops the ticker, focus, screenshots in both themes and languages).

Notes from the part A review: textures use nearest-neighbour sampling, no
mipmaps and whole-pixel positions (the atlas gutter is 1 px); the grid sent to the worker is fixed per
layout (a new layout makes a new pathfinder).

## Art P3-11 still needs

A key icon for `signing_in`, a turned chair for `offline`, the lounge clock's reset face, the
whiteboard's milestone ticks, the inbox desk's red dot, and a step for pacing (`stuck`).

## Tests (A)

- `layout/layout.test.ts`: rooms for 0-40 agents; reachability of every seat and spot for 40 seeds and
  four sizes; no plant on or beside a door, seat or spot; desks never move as the team grows; room in
  the lounge for the whole team; determinism; the belt (unwalkable, through the gates).
- `path/astar.test.ts`: A* against breadth-first lengths, determinism, nulls; the pathfinder with a fake
  worker, a failing worker and none; malformed grids and answers.
- `sprites/sprites.test.ts`: frame sizes and colours; every role has its own shape in every frame with
  colour taken away (§1.15); atlas packing; a frame for every furniture item.

## Decisions

- ADR 0058 (part A): the office engine's layout rules, determinism and the sprite format.
