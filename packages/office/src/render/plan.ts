import type { RoleId } from "@kdsah-hq/shared";
import { hashSeed } from "../layout/rng.js";
import { TILE, type Layout, type Point } from "../layout/types.js";
import type { AgentFrame } from "../sprites/art.js";
import { VARIANTS } from "../sprites/palette.js";

/** The renderer's pure decisions (no PixiJS here, so they are unit-tested in Node). */

/** One agent as the office draws it. */
export interface OfficeAgent {
  id: string;
  role: RoleId;
  name: string;
}

/** An agent's look variant: from its id, so the same agent always looks the same. */
export const variantOf = (agentId: string): number => hashSeed(agentId) % VARIANTS;

/**
 * The world's scale in the host: the largest whole zoom that fits once it is 2 or more (crisp pixels);
 * below that the office fills the space instead (a whole zoom of 1 would leave it small), never below a
 * quarter.
 */
export const fitZoom = (layout: Pick<Layout, "cols" | "rows">, w: number, h: number): number => {
  const fit = Math.min(w / (layout.cols * TILE), h / (layout.rows * TILE));
  if (!Number.isFinite(fit) || fit <= 0) return 1;
  return fit >= 2 ? Math.floor(fit) : Math.max(0.25, fit);
};

/**
 * Desks for the team: an agent keeps the desk it has; newcomers take the free desks in order (the
 * layout's desks only ever append, so nobody moves when the team grows). Agents beyond the desks get
 * none (the layout grows with the team, so this happens only past its 24-desk limit).
 */
export const assignDesks = (
  team: readonly OfficeAgent[],
  deskCount: number,
  previous: ReadonlyMap<string, number> = new Map(),
): Map<string, number> => {
  const ids = new Set(team.map((a) => a.id));
  const result = new Map<string, number>();
  const used = new Set<number>();
  for (const [id, desk] of previous) {
    if (ids.has(id) && desk < deskCount && !used.has(desk)) {
      result.set(id, desk);
      used.add(desk);
    }
  }
  let next = 0;
  for (const agent of team) {
    if (result.has(agent.id)) continue;
    while (used.has(next)) next += 1;
    if (next >= deskCount) break;
    result.set(agent.id, next);
    used.add(next);
  }
  return result;
};

export type Facing = "down" | "up" | "side";

/** Which way an agent faces stepping from `a` to `b`, and whether the side frame is mirrored (left). */
export const facingFor = (a: Point, b: Point): { facing: Facing; mirror: boolean } => {
  if (b.x > a.x) return { facing: "side", mirror: false };
  if (b.x < a.x) return { facing: "side", mirror: true };
  return { facing: b.y < a.y ? "up" : "down", mirror: false };
};

/** How fast agents walk (tiles per second) and how often their feet change. */
export const WALK_TILES_PER_SECOND = 4;
const STEP_MS = 150;

/** Where a walker is `elapsed` ms along `path`, which frame it shows, and whether it has arrived. */
export const walkAt = (
  path: readonly Point[],
  elapsed: number,
): { x: number; y: number; frame: AgentFrame; mirror: boolean; done: boolean } => {
  const last = path.at(-1) ?? { x: 0, y: 0 };
  const tiles = elapsed * (WALK_TILES_PER_SECOND / 1000);
  const i = Math.floor(tiles);
  if (path.length < 2 || i >= path.length - 1) {
    return { x: last.x, y: last.y, frame: "up-stand", mirror: false, done: true };
  }
  const a = path[i] ?? last;
  const b = path[i + 1] ?? last;
  const t = tiles - i;
  const { facing, mirror } = facingFor(a, b);
  const step = Math.floor(elapsed / STEP_MS) % 2 === 0 ? "a" : "b";
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    frame: `${facing}-${step}`,
    mirror,
    done: false,
  };
};
