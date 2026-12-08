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
  /**
   * A rounded shape with volume: lit from the top left, a darker band toward the bottom right and, with
   * `rim`, its own outline in a deep tone of its colour (softer than ink, so overlapping parts read).
   */
  const shape = (mask: Mask, base: Rgba, opts: { rim?: boolean; flat?: boolean } = {}): void => {
    const light = lighten(base, 0.22);
    const dark = shade(base, 0.8);
    const line = shade(base, 0.5);
    for (let y = 0; y < img.h; y += 1)
      for (let x = 0; x < img.w; x += 1) {
        if (!mask(x, y)) continue;
        let c = base;
        if (opts.flat !== true) {
          if (!mask(x + 2, y) || !mask(x, y + 2)) c = dark;
          else if (!mask(x - 2, y) || !mask(x, y - 2)) c = light;
        }
        if (
          opts.rim === true &&
          (!mask(x + 1, y) || !mask(x - 1, y) || !mask(x, y + 1) || !mask(x, y - 1))
        )
          c = line;
        setPixel(img, x, y, c);
      }
  };
  return { img, rect, px, clear, outline, shape };
};

export type Surface = ReturnType<typeof createSurface>;

/** Whether a pixel belongs to a shape (pixel centres are tested). */
export type Mask = (x: number, y: number) => boolean;

export const ellipse =
  (cx: number, cy: number, rx: number, ry: number): Mask =>
  (x, y) =>
    ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1;

/** A thick line through points (an arm, a leg): every pixel within r of the polyline. */
export const limb =
  (points: readonly [number, number][], r: number): Mask =>
  (x, y) => {
    const px = x + 0.5;
    const py = y + 0.5;
    for (let i = 0; i + 1 < points.length; i += 1) {
      const a = points[i];
      const b = points[i + 1];
      if (a === undefined || b === undefined) continue;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = dx * dx + dy * dy;
      const t =
        len === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len));
      const qx = a[0] + t * dx - px;
      const qy = a[1] + t * dy - py;
      if (qx * qx + qy * qy <= r * r) return true;
    }
    return false;
  };

export const roundRect =
  (x0: number, y0: number, w: number, h: number, r: number): Mask =>
  (x, y) => {
    if (x < x0 || y < y0 || x >= x0 + w || y >= y0 + h) return false;
    const cx = Math.min(Math.max(x + 0.5, x0 + r), x0 + w - r);
    const cy = Math.min(Math.max(y + 0.5, y0 + r), y0 + h - r);
    return (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r;
  };

export const union =
  (...masks: Mask[]): Mask =>
  (x, y) =>
    masks.some((m) => m(x, y));

export const minus =
  (a: Mask, b: Mask): Mask =>
  (x, y) =>
    a(x, y) && !b(x, y);

export const within =
  (a: Mask, keep: (x: number, y: number) => boolean): Mask =>
  (x, y) =>
    a(x, y) && keep(x, y);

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
