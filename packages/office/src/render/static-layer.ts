import { Container, Sprite } from "pixi.js";
import { TILE, TileKind, type Layout } from "../layout/types.js";
import { furnitureFrame } from "../sprites/atlas.js";
import { propPiece } from "./props.js";
import { roomFrames } from "./room-plan.js";
import type { OfficeTextures } from "./textures.js";

/** Chairs move with their agent (turned away) and sit over it: drawn among the people (R3). */
const LIVE: ReadonlySet<string> = new Set(["chair"]);
/** Standing pieces that cast a soft shadow on the floor (Office v2, V3). */
const CASTS: ReadonlySet<string> = new Set([
  "desk",
  "plant",
  "testBench",
  "serverRack",
  "shelf",
  "lectern",
  "inboxDesk",
  "chaiCounter",
  "fridge",
  "waterCooler",
  "meetingTable",
  "sofa",
]);
/** The redesign's art is drawn at half scale (ART_SCALE in plan.ts). */
const HALF = 0.5;

/** Tiles the room art leaves to the old 16 px art: the belt (its rollers are animated elsewhere). */
const tileFrame = (kind: number): string | undefined =>
  kind === TileKind.belt ? "tile:belt:0" : undefined;

/**
 * Everything that does not move (§1.16: static layers rendered once and cached): floors, walls and
 * furniture, rugs first, then furniture from the back row to the front. Drawn into one cached texture,
 * so a frame costs one quad for the whole room however much furniture it has.
 */
export const buildStaticLayer = (
  layout: Layout,
  textures: OfficeTextures,
  /** A desk's frame with its screens off (its kind is fixed per project and desk, R3). */
  deskFrame: (desk: number) => string,
): Container => {
  const layer = new Container({ label: "office-static", cullable: true });
  // Office v2 rooms (§8): floors, caps and doors; then the wall faces, which reach into the row in
  // front; then the shadows walls cast. Belt tiles keep their own art.
  const passes: Sprite[][] = [[], [], []];
  for (let y = 0; y < layout.rows; y += 1) {
    for (let x = 0; x < layout.cols; x += 1) {
      const pieces = roomFrames(layout, x, y);
      if (pieces.length === 0) {
        const frame = tileFrame(layout.tiles[y * layout.cols + x] ?? 0);
        if (frame === undefined) continue;
        const s = new Sprite(textures.frame(frame));
        s.position.set(x * TILE, y * TILE);
        passes[0]?.push(s);
        continue;
      }
      for (const piece of pieces) {
        const s = new Sprite(textures.frame(piece.frame));
        s.scale.set(HALF);
        s.position.set(x * TILE, y * TILE + piece.dy);
        passes[piece.pass]?.push(s);
      }
    }
  }
  for (const pass of passes) for (const s of pass) layer.addChild(s);
  // Desks (screens off; a desk at work gets its lit screens drawn over it) and plants are the redesign's
  // art at half scale, in this cached layer: one quad for the room however many there are (R3).
  const pieces = [...layout.furniture]
    .filter((f) => !LIVE.has(f.kind))
    .sort((a, b) => Number(b.kind === "rug") - Number(a.kind === "rug") || a.y - b.y || a.x - b.x);
  // Soft shadows under standing pieces, before any of them (one sprite each, in the cached layer).
  for (const f of pieces) {
    if (!CASTS.has(f.kind)) continue;
    const s = new Sprite(textures.frame("room2:shadow"));
    // Two px wider than the footprint on each side, centred on it.
    s.scale.set((f.w * TILE + 4) / 32, HALF);
    s.position.set(f.x * TILE - 2, (f.y + f.h) * TILE - 4);
    layer.addChild(s);
  }
  for (const f of pieces) {
    if (f.kind === "desk") {
      const i = layout.desks.findIndex((d) => d.desk.x === f.x && d.desk.y === f.y);
      const s = new Sprite(textures.frame(deskFrame(Math.max(0, i))));
      s.scale.set(HALF);
      s.position.set(f.x * TILE, f.y * TILE - 4);
      layer.addChild(s);
      continue;
    }
    // Office v2 props (§8, V2): the redesign's scale, placed by `propPiece`.
    const piece = propPiece(f, layout);
    if (piece !== undefined) {
      const s = new Sprite(textures.frame(piece.frame));
      s.scale.set(HALF);
      s.position.set(piece.x, piece.y);
      layer.addChild(s);
      continue;
    }
    if (f.kind === "plant") {
      const s = new Sprite(textures.frame(`plant2:${String(f.variant % 2)}`));
      s.scale.set(HALF);
      s.position.set(f.x * TILE - 2, f.y * TILE - 14);
      layer.addChild(s);
      continue;
    }
    const s = new Sprite(textures.frame(furnitureFrame(f)));
    s.position.set(f.x * TILE, f.y * TILE);
    layer.addChild(s);
  }
  // Twice the world's resolution, so the half-scale art keeps every one of its pixels.
  layer.cacheAsTexture({ scaleMode: "nearest", antialias: false, resolution: 2 });
  return layer;
};
