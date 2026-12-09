import { createSurface, hex, roundRect, type Surface } from "./draw.js";
import type { PixelImage } from "./image.js";

/**
 * Office v2 speech bubbles (phase-4.md §8, V4), drawn at twice the world's scale like the redesign's
 * art: a warm-white rounded pill with a tail toward the agent, and the bubble's sign inside: needs you
 * (!), signing in (a key), waiting on a clock, stuck (?), talking (…). The sign carries the meaning,
 * never the colour alone. Our palette; no purple.
 */

export type BubbleKind = "alert" | "key" | "clock" | "stuck" | "talk";
export const BUBBLE_KINDS: readonly BubbleKind[] = ["alert", "key", "clock", "stuck", "talk"];
export const BUBBLE_W = 28;
export const BUBBLE_H = 26;

const PAPER = hex("#f6f0e4");
const INK = hex("#1b1f3a");
const CORAL = hex("#e0604f");
const MARIGOLD = hex("#f2a53a");
const TEAL = hex("#3f7f7a");

/** The sign inside, centred in the 22 × 16 body. */
const sign = (s: Surface, kind: BubbleKind): void => {
  switch (kind) {
    case "alert":
      s.rect(12, 4, 4, 8, CORAL);
      s.rect(12, 14, 4, 3, CORAL);
      return;
    case "key":
      s.rect(7, 7, 6, 6, MARIGOLD);
      s.rect(9, 9, 2, 2, PAPER);
      s.rect(13, 9, 9, 2, MARIGOLD);
      s.rect(18, 11, 2, 3, MARIGOLD);
      s.rect(21, 11, 1, 2, MARIGOLD);
      return;
    case "clock":
      for (let y = 0; y < 12; y += 1)
        for (let x = 0; x < 12; x += 1) {
          const d = (x - 5.5) ** 2 + (y - 5.5) ** 2;
          if (d <= 36 && d >= 20) s.px(8 + x, 4 + y, TEAL);
        }
      s.rect(13, 6, 2, 5, INK);
      s.rect(14, 10, 3, 1, INK);
      return;
    case "stuck":
      s.rect(10, 4, 8, 2, MARIGOLD);
      s.rect(16, 6, 2, 4, MARIGOLD);
      s.rect(13, 9, 3, 2, MARIGOLD);
      s.rect(13, 11, 2, 2, MARIGOLD);
      s.rect(13, 14, 2, 3, MARIGOLD);
      return;
    case "talk":
      for (const x of [8, 13, 18]) s.rect(x, 9, 3, 3, INK);
      return;
  }
};

/** One bubble: body, tail at the bottom left (toward the head), the sign, one ink outline. */
export const bubbleImage = (kind: BubbleKind): PixelImage => {
  const s = createSurface(BUBBLE_W, BUBBLE_H);
  s.shape(roundRect(2, 1, 24, 19, 6), PAPER, { flat: true });
  // The tail.
  s.rect(6, 19, 5, 2, PAPER);
  s.rect(5, 21, 4, 1, PAPER);
  s.rect(4, 22, 2, 1, PAPER);
  sign(s, kind);
  s.outline();
  return s.img;
};
