import { createSurface, ellipse, hex, lighten, roundRect, shade, type Surface } from "./draw.js";
import type { PixelImage } from "./image.js";
import type { Rgba } from "./palette.js";

/**
 * Office v2 props (docs/plans/phase-4.md §8, V2): each room's furniture redrawn at twice the world's
 * scale like the R1 desks, plus new pieces (a meeting table, a fridge, a water cooler, wall decor). Filled
 * shapes, then one traced ink outline. Our palette; no purple.
 */

const WOOD = hex("#b9824f");
const WOOD_TOP = hex("#d6a46c");
const WOOD_DARK = hex("#7f5532");
const WALNUT = hex("#7a5236");
const METAL = hex("#3a4060");
const METAL_LIGHT = hex("#5a6288");
const SCREEN_OFF = hex("#262b48");
const SCREEN = hex("#3fae7d");
const SCREEN_LINE = hex("#8fe0b4");
const WHITE = hex("#f6f0e4");
const PAPER = hex("#e9e2d2");
const MARIGOLD = hex("#f2a53a");
const CORAL = hex("#e0604f");
const TEAL = hex("#3f7f7a");
const MINT = hex("#7cc4a4");
const CHAIR = hex("#3d4466");
const BOOKS: readonly Rgba[] = [
  hex("#4a78b8"),
  hex("#e09a3a"),
  hex("#3f8f5a"),
  hex("#c9573f"),
  hex("#d8c9a8"),
];

/** Legs under a table top from x0 to x1, from y down to yb. */
const legs = (s: Surface, x0: number, x1: number, y: number, yb: number, c: Rgba): void => {
  s.rect(x0, y, 3, yb - y, c);
  s.rect(x1 - 3, y, 3, yb - y, c);
};

/** A whiteboard hung on the wall, `tiles` wide: a frame, a few lines and a green tick. */
export const whiteboardImage = (tiles: number): PixelImage => {
  const w = tiles * 32;
  const s = createSurface(w, 34);
  s.rect(1, 1, w - 2, 28, METAL_LIGHT);
  s.rect(3, 3, w - 6, 24, WHITE);
  for (let i = 0; i < 3; i += 1)
    s.rect(16, 8 + i * 6, Math.floor((w - 32) * (1 - i * 0.2)), 2, hex("#9aa4c0"));
  s.rect(7, 11, 2, 2, SCREEN);
  s.rect(9, 12, 2, 2, SCREEN);
  s.rect(11, 9, 2, 3, SCREEN);
  s.rect(4, 29, w - 8, 3, METAL);
  s.rect(w - 22, 27, 8, 2, CORAL); // a marker on the tray
  s.outline();
  return s.img;
};

/** A meeting table seen from above with chairs on both long sides, `tiles` wide and two tiles deep. */
export const meetingTableImage = (tiles: number): PixelImage => {
  const w = tiles * 32;
  const s = createSurface(w, 64);
  const chairs = Math.max(2, tiles - 1);
  for (let i = 0; i < chairs; i += 1) {
    const cx = Math.round(((i + 1) * w) / (chairs + 1)) - 7;
    s.shape(roundRect(cx, 2, 14, 12, 3), CHAIR, { rim: true });
    s.shape(roundRect(cx, 50, 14, 12, 3), CHAIR, { rim: true });
  }
  s.shape(roundRect(4, 12, w - 8, 40, 5), WOOD_TOP);
  s.rect(8, 16, w - 16, 1, lighten(WOOD_TOP, 0.35));
  s.rect(4, 46, w - 8, 6, WOOD);
  // Papers, a laptop and cups on the table.
  s.rect(14, 22, 12, 9, PAPER);
  s.rect(w - 34, 24, 16, 11, METAL);
  s.rect(w - 32, 25, 12, 7, SCREEN_LINE);
  s.shape(ellipse(Math.floor(w / 2), 30, 3.5, 3.5), WHITE);
  s.outline();
  return s.img;
};

/** A wall screen with a rising bar chart (the milestone at a glance). */
export const chartScreenImage = (): PixelImage => {
  const s = createSurface(30, 22);
  s.rect(1, 1, 28, 18, METAL);
  s.rect(3, 3, 24, 14, SCREEN_OFF);
  [4, 6, 5, 9, 11].forEach((h, i) => {
    s.rect(5 + i * 4, 15 - h, 3, h, i === 4 ? MARIGOLD : SCREEN);
  });
  s.rect(13, 19, 4, 2, METAL);
  s.outline();
  return s.img;
};

/** A framed picture: a landscape (0), an abstract print (1) or a city skyline (2). */
export const pictureImage = (variant: number): PixelImage => {
  const s = createSurface(22, 18);
  s.rect(1, 1, 20, 16, WOOD_DARK);
  s.rect(3, 3, 16, 12, PAPER);
  if (variant % 3 === 0) {
    s.rect(3, 3, 16, 7, hex("#9cc9e0"));
    s.shape(ellipse(14, 6, 2, 2), MARIGOLD, { flat: true });
    s.shape(ellipse(8, 14, 7, 4), hex("#3f8f5a"), { flat: true });
    s.rect(3, 12, 16, 3, hex("#3f8f5a"));
  } else if (variant % 3 === 1) {
    s.rect(4, 4, 6, 10, TEAL);
    s.rect(11, 7, 7, 4, MARIGOLD);
    s.rect(11, 12, 4, 2, CORAL);
  } else {
    s.rect(3, 3, 16, 12, hex("#2f6b6e"));
    [5, 9, 6, 10, 7].forEach((h, i) => {
      s.rect(4 + i * 3, 15 - h, 3, h, hex("#262b48"));
      s.px(5 + i * 3, 15 - h + 2, MARIGOLD);
    });
  }
  s.outline();
  return s.img;
};

/** A cork notice board with pinned cards. */
export const noticeBoardImage = (): PixelImage => {
  const s = createSurface(26, 18);
  s.rect(1, 1, 24, 16, WOOD_DARK);
  s.rect(2, 2, 22, 14, hex("#c99a5b"));
  const cards: [number, number, Rgba][] = [
    [4, 4, WHITE],
    [11, 5, hex("#f2c070")],
    [18, 4, MINT],
    [6, 10, hex("#9cc9e0")],
    [14, 10, WHITE],
  ];
  for (const [x, y, c] of cards) {
    s.rect(x, y, 5, 5, c);
    s.px(x + 2, y, CORAL);
  }
  s.outline();
  return s.img;
};

/** A round wall clock. */
export const clockImage = (): PixelImage => {
  const s = createSurface(18, 18);
  s.shape(ellipse(9, 9, 8, 8), WOOD_DARK, { flat: true });
  s.shape(ellipse(9, 9, 6.5, 6.5), WHITE, { flat: true });
  s.rect(9, 4, 1, 5, hex("#1b1f3a"));
  s.rect(9, 9, 4, 1, CORAL);
  s.outline();
  return s.img;
};

/** A lab bench `tiles` wide with test screens showing passing checks. */
export const testBenchImage = (tiles: number): PixelImage => {
  const w = tiles * 32;
  const s = createSurface(w, 44);
  for (let i = 0; i < tiles; i += 1) {
    const x = i * 32 + 6;
    s.rect(x, 2, 20, 15, METAL);
    s.rect(x + 2, 4, 16, 11, SCREEN_OFF);
    for (let r = 0; r < 3; r += 1) {
      s.rect(x + 4, 6 + r * 3, 2, 2, r === 2 && i === tiles - 1 ? MARIGOLD : SCREEN);
      s.rect(x + 7, 6 + r * 3, 9, 1, SCREEN_LINE);
    }
    s.rect(x + 8, 17, 4, 4, METAL);
  }
  s.rect(1, 21, w - 2, 9, hex("#c0c6d8"));
  s.rect(1, 21, w - 2, 1, lighten(hex("#c0c6d8"), 0.4));
  s.rect(1, 30, w - 2, 4, METAL_LIGHT);
  legs(s, 3, w - 3, 34, 43, METAL);
  s.outline();
  return s.img;
};

/** A server rack, tall, with rows of status lights (two light patterns). */
export const serverRackImage = (variant: number): PixelImage => {
  const s = createSurface(28, 60);
  s.rect(1, 1, 26, 58, METAL);
  s.rect(3, 3, 22, 54, hex("#2a2f4a"));
  for (let r = 0; r < 8; r += 1) {
    const y = 5 + r * 6;
    s.rect(4, y, 20, 4, METAL_LIGHT);
    s.rect(4, y, 20, 1, lighten(METAL_LIGHT, 0.2));
    s.px(6, y + 2, (r + variant) % 3 === 0 ? MARIGOLD : SCREEN);
    s.px(8, y + 2, (r * 2 + variant) % 4 === 0 ? CORAL : SCREEN_LINE);
    s.rect(14, y + 2, 8, 1, hex("#262b48"));
  }
  s.outline();
  return s.img;
};

/** A bookshelf, tall, with books in three of our colours per shelf (three arrangements). */
export const bookshelfImage = (variant: number): PixelImage => {
  const s = createSurface(30, 60);
  s.rect(1, 1, 28, 58, WALNUT);
  s.rect(3, 3, 24, 54, shade(WALNUT, 0.7));
  for (let shelf = 0; shelf < 4; shelf += 1) {
    const y0 = 4 + shelf * 13;
    let x = 4;
    let i = shelf + variant;
    while (x < 25) {
      const bw = 2 + ((i * 7) % 3);
      const bh = 8 + ((i * 5) % 3);
      const c = BOOKS[i % BOOKS.length] ?? WHITE;
      s.rect(x, y0 + 11 - bh, Math.min(bw, 26 - x), bh, c);
      s.rect(x, y0 + 11 - bh, 1, bh, lighten(c, 0.25));
      x += bw + 1;
      i += 1;
    }
    s.rect(3, y0 + 11, 24, 2, WALNUT);
  }
  s.outline();
  return s.img;
};

/** A reading desk with an open book and a desk lamp. */
export const lecternImage = (): PixelImage => {
  const s = createSurface(32, 40);
  s.rect(2, 16, 28, 10, WALNUT);
  s.rect(2, 16, 28, 1, lighten(WALNUT, 0.3));
  s.rect(2, 26, 28, 4, shade(WALNUT, 0.75));
  legs(s, 4, 28, 30, 39, shade(WALNUT, 0.7));
  s.rect(7, 12, 8, 6, PAPER);
  s.rect(15, 12, 8, 6, WHITE);
  s.rect(15, 12, 1, 6, shade(PAPER, 0.8));
  s.rect(25, 6, 2, 10, METAL);
  s.rect(22, 3, 8, 4, MARIGOLD);
  s.outline();
  return s.img;
};

/** The user's desk, two tiles wide: two monitors, a keyboard and the inbox tray. */
export const inboxDeskImage = (): PixelImage => {
  const s = createSurface(64, 40);
  for (const x of [12, 30]) {
    s.rect(x, 1, 18, 13, METAL);
    s.rect(x + 2, 3, 14, 9, SCREEN);
    s.rect(x + 4, 5, 9, 1, SCREEN_LINE);
    s.rect(x + 4, 8, 6, 1, SCREEN_LINE);
    s.rect(x + 7, 14, 4, 3, METAL);
  }
  s.rect(1, 17, 62, 10, WOOD_TOP);
  s.rect(1, 17, 62, 1, lighten(WOOD_TOP, 0.35));
  s.rect(1, 27, 62, 4, WOOD);
  legs(s, 3, 61, 31, 39, WOOD_DARK);
  s.rect(22, 20, 18, 3, METAL_LIGHT);
  s.rect(48, 18, 11, 6, MARIGOLD);
  s.rect(49, 19, 9, 2, WHITE);
  s.outline();
  return s.img;
};

/** The chai counter, `tiles` wide: a long counter with an urn, cups and a jar of biscuits. */
export const chaiCounterImage = (tiles: number): PixelImage => {
  const w = tiles * 32;
  const s = createSurface(w, 44);
  s.rect(1, 14, w - 2, 8, WOOD_TOP);
  s.rect(1, 14, w - 2, 1, lighten(WOOD_TOP, 0.35));
  s.rect(1, 22, w - 2, 20, WOOD);
  for (let x = 8; x < w - 8; x += 24) {
    s.rect(x, 25, 18, 14, shade(WOOD, 0.88));
    s.rect(x + 8, 31, 3, 2, WOOD_DARK);
  }
  // The urn, cups, a jar.
  s.shape(roundRect(8, 1, 14, 15, 3), hex("#c0c6d8"), { rim: true });
  s.rect(13, 0, 4, 2, METAL);
  s.rect(21, 9, 4, 2, METAL);
  for (let i = 0; i < 3; i += 1) {
    s.rect(32 + i * 8, 9, 5, 5, WHITE);
    s.rect(33 + i * 8, 10, 3, 1, hex("#c47f1c"));
  }
  s.shape(roundRect(w - 20, 4, 10, 11, 2), hex("#d6ecf5"), { rim: true });
  s.rect(w - 18, 9, 6, 4, hex("#e09a3a"));
  s.outline();
  return s.img;
};

/** A fridge: tall, two doors, a magnet. */
export const fridgeImage = (): PixelImage => {
  const s = createSurface(28, 58);
  s.shape(roundRect(1, 1, 26, 56, 3), hex("#dfe5ea"), { rim: true });
  s.rect(2, 20, 24, 1, shade(hex("#dfe5ea"), 0.75));
  s.rect(21, 8, 2, 8, METAL_LIGHT);
  s.rect(21, 26, 2, 12, METAL_LIGHT);
  s.rect(6, 28, 4, 4, CORAL);
  s.rect(6, 36, 5, 3, MARIGOLD);
  s.outline();
  return s.img;
};

/** A water cooler: a blue bottle on a white stand. */
export const waterCoolerImage = (): PixelImage => {
  const s = createSurface(20, 50);
  s.shape(roundRect(3, 1, 14, 18, 5), hex("#7ab8d8"), { rim: true });
  s.rect(6, 4, 2, 10, hex("#c8e4f1"));
  s.shape(roundRect(2, 19, 16, 30, 2), WHITE, { rim: true });
  s.rect(6, 26, 3, 3, hex("#4a78b8"));
  s.rect(11, 26, 3, 3, CORAL);
  s.rect(5, 34, 10, 2, METAL_LIGHT);
  s.outline();
  return s.img;
};

/** One sofa seat; `left` and `right` add an armrest at that end (seats join into one sofa). */
export const sofaImage = (variant: number, left: boolean, right: boolean): PixelImage => {
  const base = variant % 2 === 0 ? hex("#3f7f7a") : hex("#b8673f");
  const s = createSurface(32, 30);
  s.rect(0, 2, 32, 14, shade(base, 0.85)); // back
  s.rect(0, 2, 32, 2, lighten(base, 0.2));
  s.rect(1, 14, 30, 10, base); // cushion
  s.rect(2, 15, 28, 1, lighten(base, 0.3));
  s.rect(0, 24, 32, 4, shade(base, 0.7));
  if (left) s.shape(roundRect(0, 6, 6, 22, 2), shade(base, 0.9), { rim: true });
  if (right) s.shape(roundRect(26, 6, 6, 22, 2), shade(base, 0.9), { rim: true });
  s.outline();
  return s.img;
};

/** A woven rug `w` by `h` tiles with a border. */
export const rugImage = (w: number, h: number, variant: number): PixelImage => {
  const colours: readonly Rgba[] = [hex("#b8673f"), hex("#3f7f7a"), hex("#4a78b8")];
  const base = colours[variant % colours.length] ?? TEAL;
  const pw = w * 32;
  const ph = h * 32;
  const s = createSurface(pw, ph);
  s.rect(2, 4, pw - 4, ph - 8, base);
  s.rect(5, 7, pw - 10, ph - 14, lighten(base, 0.12));
  s.rect(8, 10, pw - 16, ph - 20, base);
  for (let x = 10; x < pw - 10; x += 6) s.px(x, Math.floor(ph / 2), hex("#f2c070"));
  for (let x = 4; x < pw - 4; x += 3) {
    s.px(x, 2, PAPER);
    s.px(x, ph - 3, PAPER);
  }
  return s.img;
};

/** Every office v2 prop frame the layouts can ask for (the atlas draws exactly these). */
export const PROP_WIDTHS = {
  whiteboard: [2, 3, 4],
  meetingTable: [2, 3, 4],
  testBench: [2, 3],
  chaiCounter: [2, 3],
} as const;
export const RUG_SIZES: readonly (readonly [number, number])[] = [
  [3, 1],
  [4, 1],
  [5, 1],
  [6, 1],
  [5, 2],
];
