import { TILE, type Furniture, type Layout } from "../layout/types.js";

export { PROP_WIDTHS, RUG_SIZES } from "../sprites/room-props.js";

/**
 * Where office v2 props are drawn (docs/plans/phase-4.md §8, V2). Each piece is art at twice the world's
 * scale shown at half: floor pieces stand on the bottom of their tiles and are centred across them; hung
 * pieces (the whiteboard, wall decor, the clock) sit on the wall's face. Pure, so it is tested without a
 * GPU; kinds not listed here keep their 16 px art.
 */

export interface PropPiece {
  frame: string;
  /** Top-left in world px. */
  x: number;
  y: number;
}

/** Art sizes at 2x (width, height), so a piece can be placed without the atlas. */
const SIZE: Record<string, readonly [number, number]> = {
  whiteboard: [0, 34],
  meetingTable: [0, 64],
  wallDecor0: [30, 22],
  wallDecor1: [26, 18],
  wallDecor: [22, 18],
  clock: [18, 18],
  testBench: [0, 44],
  serverRack: [28, 60],
  shelf: [30, 60],
  lectern: [32, 40],
  inboxDesk: [64, 40],
  chaiCounter: [0, 44],
  fridge: [28, 58],
  waterCooler: [20, 50],
  sofa: [32, 30],
};

const sofaAt = (layout: Layout, x: number, y: number): Furniture | undefined =>
  layout.furniture.find((f) => f.kind === "sofa" && f.x === x && f.y === y);
const isSofa = (layout: Layout, x: number, y: number): boolean =>
  sofaAt(layout, x, y) !== undefined;

/** One sofa is one colour: seats in a row take the colour of the row's first seat. */
const sofaColour = (layout: Layout, f: Furniture): number => {
  let first = f;
  for (let x = f.x - 1; ; x -= 1) {
    const left = sofaAt(layout, x, f.y);
    if (left === undefined) break;
    first = left;
  }
  return first.variant % 2;
};

/** A floor piece of art width `w2` and height `h2` (2x px), standing on the bottom of its tiles. */
const standing = (f: Furniture, frame: string, w2: number, h2: number, lift = 0): PropPiece => ({
  frame,
  x: f.x * TILE + Math.round((f.w * TILE - w2 / 2) / 2),
  y: (f.y + f.h) * TILE - h2 / 2 - lift,
});

/** A piece hung on a wall tile's face (its plaster band), centred across the tile. */
const hung = (f: Furniture, frame: string, w2: number, h2: number): PropPiece => ({
  frame,
  x: f.x * TILE + Math.round((TILE - w2 / 2) / 2),
  y: f.y * TILE + 8 - Math.round(h2 / 4),
});

/** The office v2 piece for a piece of furniture, or undefined when it keeps its old art. */
export const propPiece = (f: Furniture, layout: Layout): PropPiece | undefined => {
  const v = String(f.variant);
  const tall = (kind: string): readonly [number, number] => SIZE[kind] ?? [32, 32];
  switch (f.kind) {
    case "whiteboard":
      // Hung on the north wall: it reaches up from its row onto the face above.
      return { frame: `prop2:whiteboard:${String(f.w)}`, x: f.x * TILE, y: f.y * TILE - 12 };
    case "meetingTable":
      return { frame: `prop2:meetingTable:${String(f.w)}`, x: f.x * TILE, y: f.y * TILE };
    case "wallDecor": {
      const [w, h] = tall(
        f.variant === 0 ? "wallDecor0" : f.variant === 1 ? "wallDecor1" : "wallDecor",
      );
      return hung(f, `prop2:wallDecor:${v}`, w, h);
    }
    case "clock": {
      const [w, h] = tall("clock");
      return hung(f, "prop2:clock", w, h);
    }
    case "testBench":
    case "chaiCounter": {
      const [, h] = tall(f.kind);
      return standing(f, `prop2:${f.kind}:${String(f.w)}`, f.w * 32, h, 2);
    }
    case "serverRack":
    case "shelf": {
      const [w, h] = tall(f.kind);
      return standing(
        f,
        `prop2:${f.kind}:${String(f.variant % (f.kind === "shelf" ? 3 : 2))}`,
        w,
        h,
        2,
      );
    }
    case "lectern":
    case "inboxDesk":
    case "fridge":
    case "waterCooler": {
      const [w, h] = tall(f.kind);
      return standing(f, `prop2:${f.kind}`, w, h, 2);
    }
    case "sofa": {
      const left = isSofa(layout, f.x - 1, f.y) ? "" : "L";
      const right = isSofa(layout, f.x + 1, f.y) ? "" : "R";
      const [w, h] = tall("sofa");
      return standing(f, `prop2:sofa:${String(sofaColour(layout, f))}:${left}${right}`, w, h, 1);
    }
    case "rug":
      return {
        frame: `prop2:rug:${String(f.w)}x${String(f.h)}:${String(f.variant % 3)}`,
        x: f.x * TILE,
        y: f.y * TILE,
      };
    default:
      return undefined;
  }
};
