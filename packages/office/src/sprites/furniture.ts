import { createSurface, hex, lighten, shade, type Surface } from "./draw.js";
import type { PixelImage } from "./image.js";
import type { Rgba } from "./palette.js";

/**
 * Furniture at the redesign's scale (docs/plans/p4-redesign.md R1), drawn like the avatars: filled shapes,
 * then one traced ink outline. A desk faces its seat (the agent sits south of it, seen from behind), so
 * the screens face the viewer and show the agent's state.
 */

export const DESK_W = 48;
export const DESK_H = 32;

const WOOD: Rgba = hex("#b9824f");
const WOOD_TOP: Rgba = hex("#d6a46c");
const WOOD_DARK: Rgba = hex("#7f5532");
const METAL: Rgba = hex("#3a4060");
const METAL_LIGHT: Rgba = hex("#5a6288");
const SCREEN_OFF: Rgba = hex("#262b48");
const SCREEN: Rgba = hex("#3fae7d");
const SCREEN_LINE: Rgba = hex("#8fe0b4");
const PROGRESS: Rgba = hex("#f2a53a");
const WHITE: Rgba = hex("#f6f0e4");
const LEAF: Rgba = hex("#3f8f5a");
const LEAF_LIGHT: Rgba = hex("#7cc48a");
const POT: Rgba = hex("#c0673d");
const CHAIR: Rgba = hex("#3d4466");

/** What a screen shows: off (nobody), on (idle: code lines), or a task's progress in fifths. */
export type ScreenState = "off" | "on" | "p0" | "p1" | "p2" | "p3" | "p4" | "p5";
export const SCREEN_STATES: readonly ScreenState[] = [
  "off",
  "on",
  "p0",
  "p1",
  "p2",
  "p3",
  "p4",
  "p5",
];

/** One screen's face at x, y (w × h inside its frame). */
const screen = (s: Surface, x: number, y: number, w: number, h: number, state: ScreenState) => {
  s.rect(x, y, w, h, METAL);
  const ix = x + 1;
  const iy = y + 1;
  const iw = w - 2;
  const ih = h - 2;
  if (state === "off") {
    s.rect(ix, iy, iw, ih, SCREEN_OFF);
    s.rect(ix + 1, iy + 1, 2, 1, lighten(SCREEN_OFF, 0.2)); // a glint
    return;
  }
  s.rect(ix, iy, iw, ih, SCREEN);
  // Code lines of different lengths.
  for (let row = 0; row < ih - 3; row += 2) {
    const len = [iw - 4, iw - 7, iw - 5, iw - 9][(row / 2) % 4] ?? iw - 4;
    s.rect(ix + 1 + ((row / 2) % 2), iy + 1 + row, Math.max(2, len), 1, SCREEN_LINE);
  }
  if (state !== "on") {
    const fifths = Number(state.slice(1));
    s.rect(ix + 1, iy + ih - 2, iw - 2, 1, SCREEN_OFF);
    s.rect(ix + 1, iy + ih - 2, Math.round(((iw - 2) * fifths) / 5), 1, PROGRESS);
  }
};

/** The desk itself: a wood top seen from above-front, a darker front panel and two legs. */
const deskBody = (s: Surface): void => {
  s.rect(2, 14, 44, 9, WOOD_TOP);
  s.rect(2, 21, 44, 2, WOOD);
  s.rect(3, 15, 40, 1, lighten(WOOD_TOP, 0.35));
  s.rect(2, 23, 44, 4, WOOD_DARK);
  s.rect(4, 27, 3, 3, shade(WOOD_DARK));
  s.rect(41, 27, 3, 3, shade(WOOD_DARK));
};

/** A desk with two monitors, both showing the same state. */
export const deskMonitorsImage = (state: ScreenState): PixelImage => {
  const s = createSurface(DESK_W, DESK_H);
  deskBody(s);
  for (const x of [5, 25]) {
    screen(s, x, 2, 18, 12, state);
    s.rect(x + 7, 14, 4, 2, METAL_LIGHT); // the stand
  }
  s.rect(14, 18, 20, 3, METAL_LIGHT); // keyboard
  s.rect(15, 19, 18, 1, METAL);
  s.rect(37, 18, 4, 3, WHITE); // a mug
  s.rect(38, 18, 2, 1, PROGRESS);
  s.outline();
  return s.img;
};

/** A desk with a laptop. */
export const deskLaptopImage = (state: ScreenState): PixelImage => {
  const s = createSurface(DESK_W, DESK_H);
  deskBody(s);
  screen(s, 13, 3, 22, 13, state);
  s.rect(12, 16, 24, 4, METAL_LIGHT); // the laptop's base and keys
  s.rect(14, 17, 20, 1, METAL);
  s.rect(14, 19, 20, 1, METAL);
  s.rect(4, 12, 6, 6, LEAF); // a small plant on the desk
  s.rect(5, 12, 2, 2, LEAF_LIGHT);
  s.rect(5, 17, 4, 3, POT);
  s.outline();
  return s.img;
};

export const CHAIR_W = 32;
export const CHAIR_H = 20;

/**
 * An office chair's back, seen from behind: drawn over a seated agent, it hides the lower body as a real
 * chair would.
 */
export const chairBackImage = (): PixelImage => {
  const s = createSurface(CHAIR_W, CHAIR_H);
  s.rect(9, 5, 14, 7, CHAIR);
  s.rect(10, 6, 12, 1, lighten(CHAIR, 0.25));
  s.rect(15, 12, 2, 3, METAL);
  s.rect(10, 15, 12, 2, METAL);
  s.rect(9, 17, 2, 1, METAL);
  s.rect(21, 17, 2, 1, METAL);
  s.outline();
  return s.img;
};

export const PLANT_W = 32;
export const PLANT_H = 48;

/** A tall potted plant (decor; the variant changes its leaves). */
export const plantImage = (variant: number): PixelImage => {
  const s = createSurface(PLANT_W, PLANT_H);
  const leaves: [number, number, number, number][] =
    variant % 2 === 0
      ? [
          [10, 6, 12, 10],
          [5, 14, 12, 10],
          [15, 14, 12, 10],
          [9, 22, 14, 8],
        ]
      : [
          [12, 3, 8, 14],
          [6, 10, 10, 16],
          [16, 10, 10, 16],
          [10, 20, 12, 10],
        ];
  for (const [x, y, w, h] of leaves) {
    s.rect(x, y, w, h, LEAF);
    s.rect(x + 1, y + 1, Math.max(1, w - 6), 2, LEAF_LIGHT);
  }
  s.rect(15, 28, 2, 4, shade(LEAF));
  s.rect(9, 32, 14, 10, POT);
  s.rect(9, 32, 14, 2, lighten(POT, 0.25));
  s.rect(11, 42, 10, 2, shade(POT));
  s.outline();
  return s.img;
};
