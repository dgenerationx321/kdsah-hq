import { blank, setPixel } from "./image.js";
import { INK, type Rgba } from "./palette.js";

/** A small drawing surface: filled rectangles, then the traced outline. */
export const createSurface = (w: number, h: number) => {
  const img = blank(w, h);
  const rect = (x: number, y: number, rw: number, rh: number, c: Rgba): void => {
    for (let yy = y; yy < y + rh; yy += 1)
      for (let xx = x; xx < x + rw; xx += 1) setPixel(img, xx, yy, c);
  };
  const px = (x: number, y: number, c: Rgba): void => {
    setPixel(img, x, y, c);
  };
  const clear = (x: number, y: number): void => {
    setPixel(img, x, y, [0, 0, 0, 0]);
  };
  const opaque = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < img.w && y < img.h && (img.data[(y * img.w + x) * 4 + 3] ?? 0) > 0;
  /** Every transparent pixel touching a filled one (4 neighbours) becomes ink. */
  const outline = (): void => {
    const marks: [number, number][] = [];
    for (let y = 0; y < img.h; y += 1)
      for (let x = 0; x < img.w; x += 1) {
        if (opaque(x, y)) continue;
        if (opaque(x - 1, y) || opaque(x + 1, y) || opaque(x, y - 1) || opaque(x, y + 1))
          marks.push([x, y]);
      }
    for (const [x, y] of marks) setPixel(img, x, y, INK);
  };
  return { img, rect, px, clear, outline };
};

export type Surface = ReturnType<typeof createSurface>;

const hexOf = (value: string): Rgba => {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
};
export { hexOf as hex };

/** Lighter, toward warm white (a highlight). */
export const lighten = (c: Rgba, f = 0.3): Rgba => [
  Math.round(c[0] + (246 - c[0]) * f),
  Math.round(c[1] + (240 - c[1]) * f),
  Math.round(c[2] + (228 - c[2]) * f),
  c[3],
];

/** Darker by a factor (shades are derived, so every colour has one). */
export const shade = (c: Rgba, f = 0.78): Rgba => [
  Math.round(c[0] * f),
  Math.round(c[1] * f),
  Math.round(c[2] * f),
  c[3],
];
