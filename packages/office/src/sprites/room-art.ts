import { createSurface, hex, lighten, shade } from "./draw.js";
import type { PixelImage } from "./image.js";
import type { Rgba } from "./palette.js";

/**
 * Office v2 rooms (docs/plans/phase-4.md §8, the user's reference): walls seen in 3/4 view (a dark cap
 * and a tall face with a rail, a wainscot and a skirting; windows and wall lamps on some faces) and a
 * floor of its own for each room. Drawn at twice the world's scale (32 px a tile), like the redesign's
 * furniture, and shown at half scale in the cached room layer. Every variation is fixed by position, so
 * the office looks the same on every machine. Our palette: ink navy, warm off-white, cozy wood, teal,
 * mint, marigold; no purple.
 */

export const ROOM_TILE = 32;
const S = ROOM_TILE;

/** A wall face's lower band, per room (the floor below says which room it faces). */
export const WAINSCOTS = {
  teal: hex("#3f7f7a"),
  wood: hex("#8a5a35"),
  mint: hex("#4f9a78"),
  slate: hex("#4a5874"),
  clay: hex("#b8673f"),
} as const;
export type Wainscot = keyof typeof WAINSCOTS;

/** What a face shows above its rail. */
export type FaceKind = "plain" | "window" | "lamp";

const CAP = hex("#262b48");
const CAP_EDGE = hex("#4a5378");
const PLASTER = hex("#efe4cf");
const PLASTER_SHADE = hex("#e2d4ba");
const RAIL = hex("#f6f0e4");
const SKIRT = hex("#3a2a1e");
const GLASS = hex("#9cc9e0");
const GLASS_LIGHT = hex("#d6ecf5");
const FRAME = hex("#f6f0e4");
const LAMP = hex("#f2c070");
const BRASS = hex("#c08a3a");

/** A deterministic pseudo-random value in [0, 1) for a position and a salt. */
const noise = (x: number, y: number, salt: number): number => {
  let n = (x * 374761393 + y * 668265263 + salt * 2147483647) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};

/** The top of a wall that has more wall in front of it: a dark cap with a faint stone pattern. */
export const wallCapImage = (): PixelImage => {
  const s = createSurface(S, S);
  s.rect(0, 0, S, S, CAP);
  for (let y = 0; y < S; y += 1)
    for (let x = 0; x < S; x += 1) if (noise(x, y, 1) < 0.06) s.px(x, y, shade(CAP, 1.18));
  return s.img;
};

/** A thin light edge where a cap meets a floor at its side (`left` or `right`). */
export const wallEdgeImage = (side: "left" | "right"): PixelImage => {
  const s = createSurface(S, S);
  const x = side === "left" ? 0 : S - 2;
  s.rect(x, 0, 2, S, CAP_EDGE);
  return s.img;
};

/** How far a wall face reaches down into the floor row in front of it (2x px): walls 1.5 tiles tall. */
export const FACE_DROP = 16;

/**
 * A wall with floor in front of it: the cap's front edge, then the face down to the floor. The face is
 * 1.5 tiles tall: it covers the wall's own tile and the top half of the floor row in front (people walk
 * in front of it).
 */
export const wallFaceImage = (wainscot: Wainscot, kind: FaceKind, variant: number): PixelImage => {
  const h = S + FACE_DROP;
  const s = createSurface(S, h);
  const low = WAINSCOTS[wainscot];
  // Cap (6), plaster (20), rail (2), wainscot (16), skirting (4).
  s.rect(0, 0, S, 5, CAP);
  s.rect(0, 5, S, 1, CAP_EDGE);
  s.rect(0, 6, S, 20, PLASTER);
  for (let y = 6; y < 26; y += 1)
    for (let x = 0; x < S; x += 1) if (noise(x, y, 2 + variant) < 0.08) s.px(x, y, PLASTER_SHADE);
  s.rect(0, 6, S, 2, shade(PLASTER, 0.88)); // the cap's shadow on the plaster
  s.rect(0, 26, S, 2, RAIL);
  s.rect(0, 27, S, 1, shade(RAIL, 0.82));
  s.rect(0, 28, S, 16, low);
  // Wainscot panels: a light top edge, a dark bottom and right edge, every 16 px.
  for (let x0 = 0; x0 < S; x0 += 16) {
    s.rect(x0 + 2, 30, 12, 1, lighten(low, 0.25));
    s.rect(x0 + 2, 30, 1, 11, lighten(low, 0.12));
    s.rect(x0 + 13, 31, 1, 10, shade(low, 0.75));
    s.rect(x0 + 2, 41, 12, 1, shade(low, 0.75));
  }
  s.rect(0, 44, S, 4, SKIRT);
  s.rect(0, 44, S, 1, lighten(SKIRT, 0.2));
  if (kind === "window") {
    // A window in the plaster: frame, two panes, a glare stroke and a sill.
    s.rect(6, 8, 20, 16, FRAME);
    s.rect(7, 9, 8, 14, GLASS);
    s.rect(17, 9, 8, 14, GLASS);
    for (let i = 0; i < 6; i += 1) {
      s.px(8 + i, 17 - i, GLASS_LIGHT);
      s.px(18 + i, 17 - i, GLASS_LIGHT);
    }
    s.rect(5, 24, 22, 2, shade(FRAME, 0.8));
  } else if (kind === "lamp") {
    // A wall lamp: a brass bracket and a warm shade.
    s.rect(15, 10, 2, 5, BRASS);
    s.rect(11, 14, 10, 6, LAMP);
    s.rect(11, 14, 10, 1, lighten(LAMP, 0.4));
    s.rect(11, 19, 10, 1, shade(LAMP, 0.8));
  }
  return s.img;
};

/** A doorway: a threshold strip with its jambs. `across` is a door in a wall running left to right. */
export const doorImage = (across: boolean): PixelImage => {
  const s = createSurface(S, S);
  const stone = hex("#cfc6b4");
  s.rect(0, 0, S, S, stone);
  if (across) {
    s.rect(0, 0, 3, S, CAP);
    s.rect(S - 3, 0, 3, S, CAP);
    s.rect(3, 12, S - 6, 8, WAINSCOTS.wood);
    s.rect(3, 12, S - 6, 1, lighten(WAINSCOTS.wood, 0.3));
    s.rect(3, 19, S - 6, 1, shade(WAINSCOTS.wood, 0.7));
  } else {
    s.rect(0, 0, S, 3, CAP);
    s.rect(0, S - 3, S, 3, CAP);
    s.rect(12, 3, 8, S - 6, WAINSCOTS.wood);
    s.rect(12, 3, 1, S - 6, lighten(WAINSCOTS.wood, 0.3));
  }
  return s.img;
};

/** A floor's look: which pattern and its colours. */
export type FloorLook = "oak" | "honey" | "walnut" | "lab" | "secure" | "stone" | "teal" | "clay";

const PLANKS: Record<"oak" | "honey" | "walnut", Rgba> = {
  oak: hex("#c08a55"),
  honey: hex("#d4a467"),
  walnut: hex("#8f6040"),
};

/** Planks four to a tile, seams staggered by row and variant, with grain. */
const planks = (base: Rgba, variant: number): PixelImage => {
  const s = createSurface(S, S);
  for (let row = 0; row < 4; row += 1) {
    const y0 = row * 8;
    const tone = noise(row, variant, 3) < 0.5 ? base : shade(base, 0.94);
    s.rect(0, y0, S, 8, tone);
    s.rect(0, y0, S, 1, lighten(tone, 0.18));
    s.rect(0, y0 + 7, S, 1, shade(tone, 0.72));
    const seam = Math.floor(noise(row, variant, 4) * S);
    s.rect(seam, y0, 1, 7, shade(tone, 0.72));
    for (let i = 0; i < 3; i += 1) {
      const gx = Math.floor(noise(row, variant * 7 + i, 5) * (S - 6));
      const gy = y0 + 2 + Math.floor(noise(row, variant * 5 + i, 6) * 4);
      s.rect(gx, gy, 4 + i, 1, shade(tone, 0.86));
    }
  }
  return s.img;
};

/** Square tiles two to a side with grout and a lit corner. */
const tiles = (a: Rgba, b: Rgba, variant: number): PixelImage => {
  const s = createSurface(S, S);
  const grout = shade(a, 0.84);
  s.rect(0, 0, S, S, grout);
  for (let ty = 0; ty < 2; ty += 1)
    for (let tx = 0; tx < 2; tx += 1) {
      const c = (tx + ty + variant) % 2 === 0 ? a : b;
      s.rect(tx * 16 + 1, ty * 16 + 1, 15, 15, c);
      s.rect(tx * 16 + 1, ty * 16 + 1, 15, 1, lighten(c, 0.35));
      s.rect(tx * 16 + 1, ty * 16 + 1, 1, 15, lighten(c, 0.2));
    }
  return s.img;
};

/** Large polished slabs with a fine speckle. */
const stone = (variant: number): PixelImage => {
  const s = createSurface(S, S);
  const base = variant % 2 === 0 ? hex("#d8d0c0") : hex("#d0c7b5");
  s.rect(0, 0, S, S, base);
  for (let y = 0; y < S; y += 1)
    for (let x = 0; x < S; x += 1)
      if (noise(x, y, 7 + variant) < 0.07) s.px(x, y, shade(base, 0.9));
  s.rect(0, S - 1, S, 1, shade(base, 0.82));
  s.rect(S - 1, 0, 1, S, shade(base, 0.82));
  s.rect(0, 0, S, 1, lighten(base, 0.3));
  return s.img;
};

/** A woven carpet: two tones in a small diamond weave. */
const carpet = (base: Rgba, variant: number): PixelImage => {
  const s = createSurface(S, S);
  s.rect(0, 0, S, S, base);
  const dot = lighten(base, 0.14);
  const deep = shade(base, 0.88);
  for (let y = 0; y < S; y += 1)
    for (let x = 0; x < S; x += 1) {
      const d = (x + y + variant * 2) % 8;
      const e = (x - y + 64) % 8;
      if (d === 0 || e === 0) s.px(x, y, dot);
      else if ((x + y) % 2 === 0 && noise(x, y, 8) < 0.12) s.px(x, y, deep);
    }
  return s.img;
};

/** A floor tile of a look, in one of four variants. */
export const floorImage = (look: FloorLook, variant: number): PixelImage => {
  switch (look) {
    case "oak":
    case "honey":
    case "walnut":
      return planks(PLANKS[look], variant);
    case "lab":
      return tiles(hex("#e3e8ec"), hex("#d6dde3"), variant);
    case "secure":
      return tiles(hex("#c9d1da"), hex("#bcc6d1"), variant);
    case "stone":
      return stone(variant);
    case "teal":
      return carpet(hex("#2f6b6e"), variant);
    case "clay":
      return carpet(hex("#a85a3c"), variant);
  }
};

/** A soft shadow cast on the floor: under a wall face (`top`) or beside a wall (`left`). */
export const floorShadeImage = (side: "top" | "left"): PixelImage => {
  const s = createSurface(S, S);
  const strengths = [0.34, 0.24, 0.16, 0.1, 0.05];
  strengths.forEach((a, i) => {
    const c: Rgba = [27, 31, 58, Math.round(a * 255)];
    if (side === "top") s.rect(0, i, S, 1, c);
    else s.rect(i, 0, 1, S, c);
  });
  return s.img;
};

export const FLOOR_LOOKS: readonly FloorLook[] = [
  "oak",
  "honey",
  "walnut",
  "lab",
  "secure",
  "stone",
  "teal",
  "clay",
];
export const FACE_KINDS: readonly FaceKind[] = ["plain", "window", "lamp"];
export const FLOOR_VARIANTS = 4;
export const FACE_VARIANTS = 2;
export { noise as roomNoise };

/** A soft round shadow under a standing piece, 32 px wide (scaled across the piece's footprint). */
export const furnitureShadowImage = (): PixelImage => {
  const s = createSurface(S, 10);
  for (let y = 0; y < 10; y += 1)
    for (let x = 0; x < S; x += 1) {
      const d = ((x + 0.5 - S / 2) / (S / 2)) ** 2 + ((y + 0.5 - 5) / 5) ** 2;
      if (d <= 1) s.px(x, y, [27, 31, 58, Math.round(70 * (1 - d * 0.6))]);
    }
  return s.img;
};

/** Daylight falling on the floor below a window: a soft patch that widens and fades. */
export const windowLightImage = (): PixelImage => {
  const h = 40;
  const s = createSurface(S, h);
  for (let y = 0; y < h; y += 1) {
    const spread = 6 + Math.floor((y / h) * 8);
    const a = Math.round(52 * (1 - y / h));
    for (let x = Math.max(0, 16 - spread); x < Math.min(S, 16 + spread); x += 1) {
      s.px(x, y, [255, 246, 220, a]);
    }
  }
  return s.img;
};
