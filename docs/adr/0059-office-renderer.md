# ADR 0059: The office renderer — PixiJS under the CSP, frame pacing, the Office screen

Date: 2026-12-05 · Status: Accepted · Phase plan: docs/plans/phase-3.md P3-10 (docs/plans/p3-10-office-engine.md)

## Context

§1.16 asks the office to use PixiJS (WebGL), one texture atlas, cached static layers, culling, pooling,
a lower idle frame rate, nothing in background tabs and A\* off the render path, and the office bundle
to load after the dashboard. The UI's CSP allows no eval and no inline styles (ADR 0046). ADR 0058 built
the pure engine; this records how it is drawn.

## Decision

1. **Where it lives.** `packages/office/src/render` (export `@kdsah-hq/office/render`) with its own
   tsconfig that adds DOM types; the engine keeps none (ADR 0058 §8). PixiJS 8.23.0 (MIT; its
   dependencies are MIT, ISC and BSD-3-Clause), pinned.
2. **Under the CSP.** `pixi.js/unsafe-eval` is imported before PixiJS so shaders compile without
   `new Function`; the atlas is drawn into a canvas and uploaded from there (no image loading, no blob
   workers). PixiJS's own accessibility overlay is off: the page owns `Tab` (ADR 0050) and screen readers
   get the team as a list beside the canvas.
3. **Drawing.** One texture from the atlas, nearest-neighbour, no mipmaps, whole-pixel positions. Floors,
   walls and furniture go into one container drawn once with `cacheAsTexture`; monitors (on at occupied
   desks) and agents are separate. Agents are pooled sprites, depth-sorted by their feet, culled with
   PixiJS's culler. The world scales to the largest whole zoom from 2 up, and fills the space below that.
4. **Frame pacing.** The ticker is capped at 60 fps while anyone walks and 30 fps otherwise, and stops
   while the tab is hidden (`visibilitychange`). The renderer counts the frames it actually draws; the
   Office screen writes them to `data-fps` / `data-max-fps` / `data-running` for the budget checks
   (P3-14).
5. **Desks and walking.** Agents take desks in hiring order and keep them; leavers free theirs
   (`assignDesks`). The layout grows when the team outgrows its desks (desks only append, ADR 0058).
   `walk(agent, tile)` asks the A\* worker for a path and moves along it at four tiles a second with
   alternating steps; with reduced motion agents are placed at once, and turning reduced motion on makes
   walkers arrive. Looks come from the agent id (`variantOf`).
6. **The Office screen** (`/p/:id`) loads the renderer and the A\* worker (Vite `?worker` of
   `@kdsah-hq/office/path-worker`) as their own chunks, so the first load does not grow. It follows the
   theme's background token and reduced motion. Without WebGL it says so and points to Home. The
   placeholder it replaces is removed.

7. **Robustness** (part B review): WebGL only (`preference: ["webgl"]`, no silent Canvas or WebGPU
   fallback); a start that fails after PixiJS is up tears everything down; the handle is inert after
   `destroy`; a later walk, place or reduced motion supersedes a walk whose path was still being found
   (its promise resolves; a redirected walker continues from where it is); the host's own size changes
   are followed (`ResizeObserver`); the room and monitors take no pointer events and are not walked by
   the culler; monitors change textures instead of being rebuilt; agents are clickable only when the
   screen asks; PixiJS's mobile accessibility button is removed. The Office screen applies whatever
   changed while the renderer loaded, rebuilds only when the team itself changes, sends a failed chunk
   to the reload notice (anything else to the no-WebGL notice), and is keyed by project.

## Consequences

- P3-11 drives `walk` / `place` from the event stream and adds the state looks, the drawer on click and
  the HUD overlay.
- The renderer is exercised only in the browser (Playwright); its pure decisions (`fitZoom`,
  `assignDesks`, `walkAt`, `facingFor`, `variantOf`) are unit-tested.
