import type { AgentStatus, RoleId } from "@kdsah-hq/shared";
import { hashSeed } from "../layout/rng.js";
import { TILE, type Layout, type Point, type RoomKind } from "../layout/types.js";
import type { AgentFrame } from "../sprites/art.js";
import type { AvatarPose } from "../sprites/avatar.js";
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

/**
 * The redesign's art (R1, 40×60 people and 64×40 desks) is drawn at half scale: a tile is 16 world
 * pixels, a person 20×30 and a desk 32×20 (two tiles), so at the usual zoom of 2 every art pixel is one
 * screen pixel (R3).
 */
export const ART_SCALE = 0.5;

/**
 * Every frame the office's life can ask for: the walking and typing frames, and the redesign's reactions
 * (R4): waving (two frames), a hand up, a celebration, scratching the head, chai on the sofa.
 */
export type OfficeFrame =
  AgentFrame | "wave-0" | "wave-1" | "hand-up" | "celebrate" | "scratch" | "chai";

/** The pose of the redesign's art for each frame the office's life asks for. */
export const POSE_OF: Readonly<Record<OfficeFrame, AvatarPose>> = {
  "wave-0": "wave1",
  "wave-1": "wave2",
  "hand-up": "handUp",
  celebrate: "celebrate",
  scratch: "scratch",
  chai: "sitChai",
  "down-stand": "down",
  "down-a": "downWalk1",
  "down-b": "downWalk2",
  "up-stand": "up",
  "up-a": "upWalk1",
  "up-b": "upWalk2",
  "side-stand": "side",
  "side-a": "sideWalk1",
  "side-b": "sideWalk2",
  "type-0": "sitType1",
  "type-1": "sitType2",
};

/** Seated frames: the agent sits at its desk, centred on the two-tile desk, behind its chair. */
export const isSeated = (frame: OfficeFrame): boolean => frame === "type-0" || frame === "type-1";

/**
 * Where a person is drawn for a tile and frame (world pixels, top-left of the half-scale sprite) and its
 * depth. Standing: feet on the tile's bottom, centred on it. Seated: centred on the desk above the seat,
 * its head over the desk's front edge (the desk is drawn from the seat's column, two tiles wide).
 */
export const personAt = (
  x: number,
  y: number,
  frame: OfficeFrame,
): { left: number; top: number; z: number } =>
  isSeated(frame)
    ? { left: x * TILE + 6, top: y * TILE - 12, z: y * TILE + 1 }
    : { left: x * TILE - 2, top: y * TILE - 12, z: y * TILE + 2 };

/** A desk's look, fixed per project and desk: mostly two monitors, every third desk a laptop. */
export const deskKindOf = (seed: string, desk: number): "monitors" | "laptop" =>
  hashSeed(`${seed}:desk:${String(desk)}`) % 3 === 0 ? "laptop" : "monitors";

/** How an agent's status reads on its name tag (R3b): a shape and a colour, never colour alone. */
export type TagStatus = "working" | "idle" | "needsYou" | "stuck" | "paused" | "away" | "starting";

export const tagStatusOf = (status: AgentStatus): TagStatus => {
  switch (status) {
    case "working":
      return "working";
    case "needs_input":
      return "needsYou";
    case "stuck":
      return "stuck";
    case "paused":
      return "paused";
    case "offline":
    case "stopped":
      return "away";
    case "provisioning":
    case "signing_in":
      return "starting";
    case "idle":
      return "idle";
  }
};

/** Each tag status's glyph (its shape) and colour (the office palette: mint, marigold, coral, muted). */
export const TAG_LOOK: Readonly<Record<TagStatus, { glyph: string; color: number }>> = {
  working: { glyph: "●", color: 0x3fae7d },
  idle: { glyph: "○", color: 0x9aa0b8 },
  needsYou: { glyph: "!", color: 0xf2a53a },
  stuck: { glyph: "?", color: 0xe0604f },
  paused: { glyph: "‖", color: 0x9aa0b8 },
  away: { glyph: "–", color: 0x6a7090 },
  starting: { glyph: "…", color: 0x9aa0b8 },
};

/** The rooms that get a label (the corridor is just the way through). */
/**
 * Each labelled room's pixel icon on its name pill (Office v2, V3): 7 by 7, "#" lit. A flag for the war
 * room, a tick for QA, a shield for Security, a magnifier for Review, a screen for the dev floor, a tray
 * for your desk, a cup for the lounge. Drawn in the accent colour; the name beside it says the same.
 */
export const ROOM_ICONS: Readonly<Record<(typeof LABELLED_ROOMS)[number], readonly string[]>> = {
  warRoom: ["#......", "#####..", "######.", "#####..", "#......", "#......", "#......"],
  qaLab: [".......", "......#", ".....##", "#...##.", "##.##..", ".###...", "..#...."],
  securityRoom: ["###.###", "#######", "#######", "#######", ".#####.", "..###..", "...#..."],
  reviewDesk: [".###...", "#...#..", "#...#..", "#...#..", ".###...", "....##.", ".....##"],
  devFloor: ["#######", "#.....#", "#.....#", "#######", "...#...", "..###..", "......."],
  userDesk: [".......", "#.....#", "#.....#", "#.###.#", "#######", "#######", "......."],
  chaiLounge: [".#.#...", ".......", "#####..", "#####.#", "#####.#", ".###.#.", "......."],
};

export const LABELLED_ROOMS = [
  "warRoom",
  "qaLab",
  "securityRoom",
  "reviewDesk",
  "devFloor",
  "userDesk",
  "chaiLounge",
] as const satisfies readonly RoomKind[];

/**
 * Adaptive resolution (§1.16): a machine that cannot keep the office's active rate (no GPU, a software
 * renderer) draws it with fewer pixels, which the browser scales up; a real GPU keeps every pixel. One
 * second under 40 fps while active steps down by a quarter (never below half the device's resolution);
 * five seconds at 57 or more steps back up. Idle (30 fps by design) never counts.
 */
export const adaptResolution = (s: {
  current: number;
  base: number;
  fps: number;
  active: boolean;
  low: number;
  high: number;
}): { next: number; low: number; high: number } => {
  if (!s.active) return { next: s.current, low: 0, high: 0 };
  if (s.fps < 40) {
    const next = Math.max(s.base * 0.5, s.current * 0.75);
    return { next, low: 0, high: 0 };
  }
  if (s.fps >= 57 && s.current < s.base) {
    const high = s.high + 1;
    if (high >= 5) return { next: Math.min(s.base, s.current / 0.75), low: 0, high: 0 };
    return { next: s.current, low: 0, high };
  }
  return { next: s.current, low: 0, high: 0 };
};
