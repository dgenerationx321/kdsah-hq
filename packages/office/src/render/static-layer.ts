import { Container, Sprite } from "pixi.js";
import { TILE, TileKind, type Layout } from "../layout/types.js";
import { furnitureFrame } from "../sprites/atlas.js";
import type { OfficeTextures } from "./textures.js";

const LIVE: ReadonlySet<string> = new Set(["desk", "chair", "plant"]);

/** The floor frame for a tile (quiet two-tone patterns alternate by position). */
const tileFrame = (kind: number, x: number, y: number): string | undefined => {
  switch (kind) {
    case TileKind.wall:
      return "tile:wall";
    case TileKind.door:
      return "tile:door";
    case TileKind.floor:
      return `tile:floor:${String((x + y) % 2)}`;
    case TileKind.carpet:
      return "tile:carpet:0";
    case TileKind.tile:
      return `tile:tile:${String((x + y) % 2)}`;
    case TileKind.wood:
      return `tile:wood:${String(y % 2)}`;
    case TileKind.belt:
      return "tile:belt:0";
    default:
      return undefined;
  }
};

/**
 * Everything that does not move (§1.16: static layers rendered once and cached): floors, walls and
 * furniture, rugs first, then furniture from the back row to the front. Drawn into one cached texture,
 * so a frame costs one quad for the whole room however much furniture it has.
 */
export const buildStaticLayer = (layout: Layout, textures: OfficeTextures): Container => {
  const layer = new Container({ label: "office-static", cullable: true });
  for (let y = 0; y < layout.rows; y += 1) {
    for (let x = 0; x < layout.cols; x += 1) {
      const frame = tileFrame(layout.tiles[y * layout.cols + x] ?? 0, x, y);
      if (frame === undefined) continue;
      const s = new Sprite(textures.frame(frame));
      s.position.set(x * TILE, y * TILE);
      layer.addChild(s);
    }
  }
  // Desks, chairs and plants are the redesign's art, drawn among the people so depth sorts them (R3).
  const pieces = [...layout.furniture]
    .filter((f) => !LIVE.has(f.kind))
    .sort((a, b) => Number(b.kind === "rug") - Number(a.kind === "rug") || a.y - b.y || a.x - b.x);
  for (const f of pieces) {
    const s = new Sprite(textures.frame(furnitureFrame(f)));
    s.position.set(f.x * TILE, f.y * TILE);
    layer.addChild(s);
  }
  layer.cacheAsTexture({ scaleMode: "nearest", antialias: false });
  return layer;
};
