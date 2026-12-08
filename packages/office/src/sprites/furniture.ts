import { createSurface, ellipse, hex, lighten, roundRect, shade, type Surface } from "./draw.js";
import type { PixelImage } from "./image.js";
import type { Rgba } from "./palette.js";

/**
 * Furniture at the redesign's scale (docs/plans/p4-redesign.md R1), drawn like the avatars: filled shapes,
 * then one traced ink outline. A desk faces its seat (the agent sits south of it, seen from behind), so
 * the screens face the viewer and show the agent's state.
 */

export const DESK_W = 64;
export const DESK_H = 40;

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
  s.rect(2, 18, 60, 11, WOOD_TOP);
  s.rect(2, 27, 60, 2, WOOD);
  s.rect(3, 19, 56, 1, lighten(WOOD_TOP, 0.35));
  s.rect(2, 29, 60, 5, WOOD_DARK);
  s.rect(3, 30, 58, 1, shade(WOOD_DARK, 0.85));
  s.rect(5, 34, 3, 4, shade(WOOD_DARK));
  s.rect(56, 34, 3, 4, shade(WOOD_DARK));
};

/** A desk with two monitors, both showing the same state. */
export const deskMonitorsImage = (state: ScreenState): PixelImage => {
  const s = createSurface(DESK_W, DESK_H);
  deskBody(s);
  for (const x of [9, 33]) {
    screen(s, x, 2, 22, 15, state);
    s.rect(x + 9, 17, 4, 2, METAL_LIGHT); // the stand
    s.rect(x + 7, 19, 8, 1, METAL);
  }
  s.rect(20, 23, 24, 3, METAL_LIGHT); // keyboard
  s.rect(21, 24, 22, 1, METAL);
  s.rect(48, 22, 4, 3, METAL_LIGHT); // mouse
  s.rect(4, 21, 5, 4, WHITE); // a mug
  s.rect(5, 21, 3, 1, PROGRESS);
  s.rect(55, 20, 6, 5, lighten(WHITE, 0)); // papers
  s.rect(56, 21, 4, 1, METAL_LIGHT);
  s.rect(56, 23, 3, 1, METAL_LIGHT);
  s.outline();
  return s.img;
};

/** A desk with a laptop. */
export const deskLaptopImage = (state: ScreenState): PixelImage => {
  const s = createSurface(DESK_W, DESK_H);
  deskBody(s);
  screen(s, 19, 5, 26, 16, state);
  s.rect(18, 21, 28, 5, METAL_LIGHT); // the laptop's base and keys
  s.rect(20, 22, 24, 1, METAL);
  s.rect(20, 24, 24, 1, METAL);
  s.shape(ellipse(7, 14, 4, 4.5), LEAF, { rim: true }); // a small plant on the desk
  s.rect(5, 18, 5, 5, POT);
  s.rect(50, 21, 8, 5, WHITE); // a notebook
  s.rect(51, 22, 6, 1, METAL_LIGHT);
  s.outline();
  return s.img;
};

export const CHAIR_W = 40;
export const CHAIR_H = 24;

/**
 * An office chair's back, seen from behind: drawn over a seated agent, it hides the lower body as a real
 * chair would.
 */
export const chairBackImage = (): PixelImage => {
  const s = createSurface(CHAIR_W, CHAIR_H);
  s.shape(roundRect(10, 3, 20, 11, 3), CHAIR, { rim: true });
  s.rect(19, 14, 2, 4, METAL);
  s.rect(12, 18, 16, 2, METAL);
  s.shape(ellipse(12, 21, 1.6, 1.6), METAL, { rim: true });
  s.shape(ellipse(28, 21, 1.6, 1.6), METAL, { rim: true });
  s.shape(ellipse(20, 21.5, 1.6, 1.6), METAL, { rim: true });
  s.outline();
  return s.img;
};

export const PLANT_W = 40;
export const PLANT_H = 60;

/** A tall potted plant (decor; the variant changes its leaves). */
export const plantImage = (variant: number): PixelImage => {
  const s = createSurface(PLANT_W, PLANT_H);
  const leaves: [number, number, number, number][] =
    variant % 2 === 0
      ? [
          [20, 12, 7, 8],
          [12, 22, 7, 7],
          [28, 22, 7, 7],
          [20, 30, 9, 6],
        ]
      : [
          [20, 9, 5, 9],
          [12, 18, 6, 10],
          [28, 18, 6, 10],
          [17, 30, 6, 6],
          [24, 30, 6, 6],
        ];
  s.rect(19, 30, 2, 12, shade(LEAF, 0.7)); // the stem
  for (const [cx, cy, rx, ry] of leaves) s.shape(ellipse(cx, cy, rx, ry), LEAF, { rim: true });
  s.shape(roundRect(11, 40, 18, 15, 3), POT, { rim: true });
  s.rect(12, 41, 16, 2, lighten(POT, 0.25));
  s.outline();
  return s.img;
};
