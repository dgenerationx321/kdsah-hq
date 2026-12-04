import { COLORS, INK, SURFACES, type Rgba } from "./palette.js";

/** An RGBA pixel buffer (what the atlas is packed from). */
export interface PixelImage {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

export const blank = (w: number, h: number): PixelImage => ({
  w,
  h,
  data: new Uint8ClampedArray(w * h * 4),
});

export const setPixel = (img: PixelImage, x: number, y: number, c: Rgba): void => {
  if (x < 0 || y < 0 || x >= img.w || y >= img.h) return;
  const i = (y * img.w + x) * 4;
  img.data[i] = c[0];
  img.data[i + 1] = c[1];
  img.data[i + 2] = c[2];
  img.data[i + 3] = c[3];
};

export const fill = (
  img: PixelImage,
  x: number,
  y: number,
  w: number,
  h: number,
  c: Rgba,
): void => {
  for (let yy = y; yy < y + h; yy += 1)
    for (let xx = x; xx < x + w; xx += 1) setPixel(img, xx, yy, c);
};

/** Paints letter rows; `.` stays transparent, every other letter must be in `colors`. */
export const paint = (
  rows: readonly string[],
  colors: Readonly<Record<string, Rgba>> = COLORS,
): PixelImage => {
  const h = rows.length;
  const w = rows[0]?.length ?? 0;
  const img = blank(w, h);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      const letter = row[x] ?? ".";
      if (letter === ".") continue;
      const c = colors[letter];
      if (c === undefined) throw new Error(`No colour for "${letter}"`);
      setPixel(img, x, y, c);
    }
  });
  return img;
};

const T = 16;
const O = INK;

/** A floor tile: two tones in a quiet checker of 8 px squares (variant shifts which tone leads). */
export const floorTile = (tones: readonly [Rgba, Rgba], variant: number): PixelImage => {
  const img = blank(T, T);
  const [a, b] = variant % 2 === 0 ? tones : [tones[1], tones[0]];
  for (let y = 0; y < T; y += 1) {
    for (let x = 0; x < T; x += 1) setPixel(img, x, y, (x >> 3) ^ (y >> 3) ? b : a);
  }
  return img;
};

/** Wood planks: long boards with seams. */
export const woodTile = (variant: number): PixelImage => {
  const img = blank(T, T);
  const [a, b] = SURFACES.wood;
  for (let y = 0; y < T; y += 1) {
    const board = y >> 2;
    fill(img, 0, y, T, 1, (board + variant) % 2 === 0 ? a : b);
  }
  for (let board = 0; board < 4; board += 1) {
    const seam = (board * 5 + variant * 3) % T;
    fill(img, seam, board * 4, 1, 4, SURFACES.woodSeam);
    fill(img, 0, board * 4 + 3, T, 1, b);
  }
  return img;
};

/** A wall: dark top, lighter face with a line, seen from above at a slight angle. */
export const wallTile = (): PixelImage => {
  const img = blank(T, T);
  fill(img, 0, 0, T, 10, SURFACES.wallTop);
  fill(img, 0, 10, T, 6, SURFACES.wallFace);
  fill(img, 0, 10, T, 1, SURFACES.wallLine);
  return img;
};

/** An open doorway: a wooden threshold. */
export const doorTile = (): PixelImage => {
  const img = blank(T, T);
  fill(img, 0, 0, T, T, SURFACES.floor[0]);
  fill(img, 1, 6, 14, 4, SURFACES.door);
  fill(img, 1, 6, 14, 1, O);
  fill(img, 1, 9, 14, 1, O);
  return img;
};

/** A belt segment; the two frames move the rollers so the belt seems to run. */
export const beltTile = (frame: number): PixelImage => {
  const img = blank(T, T);
  fill(img, 0, 2, T, 12, SURFACES.belt);
  fill(img, 0, 2, T, 1, O);
  fill(img, 0, 13, T, 1, O);
  for (let x = frame * 2; x < T; x += 4) fill(img, x, 3, 1, 10, SURFACES.beltLine);
  fill(img, 0, 14, T, 2, SURFACES.beltRoller);
  return img;
};

/**
 * Each lamp's glyph, 7 x 5 (x = lit): three dots while checking, a check when passed, a cross when
 * failed — so a gate's state reads by shape, not only colour (§1.15).
 */
const LAMP_GLYPHS: Record<"amber" | "green" | "red", readonly string[]> = {
  amber: [".......", ".......", "x.x.x.x", ".......", "......."],
  green: ["......x", ".....x.", "x...x..", ".x.x...", "..x...."],
  red: ["x.....x", ".x...x.", "..x.x..", ".x...x.", "x.....x"],
};

/** A gate arch over the belt with its lamp: off, or a lit glyph (amber checking, green passed, red failed). */
export const gateTile = (lamp: "off" | "amber" | "green" | "red"): PixelImage => {
  const img = blank(T, T);
  fill(img, 1, 0, 2, T, SURFACES.wallTop);
  fill(img, 13, 0, 2, T, SURFACES.wallTop);
  fill(img, 1, 0, 14, 7, SURFACES.wallTop);
  fill(img, 1, 0, 14, 1, O);
  // The lamp plate.
  fill(img, 4, 1, 9, 6, O);
  fill(img, 5, 1, 7, 5, SURFACES.lampOff);
  if (lamp !== "off") {
    const color =
      lamp === "amber"
        ? SURFACES.lampAmber
        : lamp === "green"
          ? SURFACES.lampGreen
          : SURFACES.lampRed;
    LAMP_GLYPHS[lamp].forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        if (row[x] === "x") setPixel(img, 5 + x, 1 + y, color);
      }
    });
  }
  return img;
};

/** The war-room whiteboard (w tiles wide): ruled lines; P3-11 writes the milestones on it. */
export const whiteboard = (w: number): PixelImage => {
  const img = blank(w * T, T);
  fill(img, 0, 1, w * T, 13, O);
  fill(img, 1, 2, w * T - 2, 11, SURFACES.board);
  for (let y = 4; y < 12; y += 3) fill(img, 4, y, w * T - 8, 1, SURFACES.boardLine);
  fill(img, 2, 14, 3, 2, O);
  fill(img, w * T - 5, 14, 3, 2, O);
  return img;
};

/** A long bench of w tiles: a lab bench (variant 0) or a counter with cups (chai, variant 1). */
export const bench = (w: number, kind: "lab" | "chai" | "inbox", variant: number): PixelImage => {
  const img = blank(w * T, T);
  const top = kind === "lab" ? SURFACES.bench : SURFACES.counterTop;
  const body = kind === "lab" ? SURFACES.wallFace : SURFACES.counter;
  fill(img, 0, 3, w * T, 12, O);
  fill(img, 1, 4, w * T - 2, 4, top);
  fill(img, 1, 8, w * T - 2, 6, body);
  if (kind === "chai") {
    for (let x = 4; x < w * T - 4; x += 7) {
      fill(img, x, 1, 4, 3, SURFACES.cup);
      fill(img, x + 1, 1, 2, 1, SURFACES.chai);
    }
  } else if (kind === "lab") {
    for (let x = 3 + variant * 2; x < w * T - 4; x += 9) fill(img, x, 1, 3, 3, SURFACES.lampGreen);
  } else {
    // The user's inbox tray on the desk.
    fill(img, 4, 1, 8, 3, O);
    fill(img, 5, 1, 6, 2, SURFACES.board);
  }
  return img;
};

/** A rug of w × h tiles with a border (variant picks its colour). */
export const rug = (w: number, h: number, variant: number): PixelImage => {
  const img = blank(w * T, h * T);
  const c = SURFACES.rugs[variant % SURFACES.rugs.length] ?? SURFACES.rugs[0];
  fill(img, 2, 2, w * T - 4, h * T - 4, c);
  fill(img, 4, 4, w * T - 8, 1, SURFACES.rugEdge);
  fill(img, 4, h * T - 5, w * T - 8, 1, SURFACES.rugEdge);
  return img;
};

/** The sign over the belt's way out: an arrow. */
export const mainSign = (): PixelImage => {
  const img = blank(T, T);
  fill(img, 1, 3, 14, 9, O);
  fill(img, 2, 4, 12, 7, SURFACES.lampGreen);
  fill(img, 4, 7, 6, 1, SURFACES.board);
  fill(img, 9, 5, 1, 5, SURFACES.board);
  fill(img, 10, 6, 1, 3, SURFACES.board);
  fill(img, 11, 7, 1, 1, SURFACES.board);
  return img;
};

/** The wall cost meter (§1.15): a gauge that turns red near the budget. */
export const costMeter = (hot: boolean): PixelImage => {
  const img = blank(T, T);
  fill(img, 2, 2, 12, 11, O);
  fill(img, 3, 3, 10, 9, SURFACES.meter);
  fill(img, 4, 8, hot ? 8 : 4, 3, hot ? SURFACES.meterHot : SURFACES.meterOk);
  fill(img, 4, 4, 8, 1, SURFACES.board);
  return img;
};
