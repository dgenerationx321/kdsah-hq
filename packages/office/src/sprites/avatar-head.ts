import {
  ellipse,
  limb,
  minus,
  roundRect,
  shade,
  union,
  within,
  type Mask,
  type Surface,
} from "./draw.js";
import { INK } from "./palette.js";
import {
  BLUSH,
  METAL,
  MOUTH,
  WHITE,
  at,
  type AvatarLook,
  type HairStyle,
  type Mood,
} from "./avatar-look.js";

/** The heads: face, hair by style and accessory, from the front, the back and the side. */

const spikes = (xs: readonly number[], lean: number): Mask =>
  union(
    ...xs.map((x) =>
      limb(
        [
          [x, 10],
          [x + lean * 2, 4.5],
        ],
        1.4,
      ),
    ),
  );

/** Where the hair sits over a front face: cap and fringe, by style. */
const hairFrontMask = (style: HairStyle): Mask => {
  const cap = ellipse(20, 13.5, 9.6, 8.2);
  // The fringe's jagged lower edge across the forehead.
  const fringe = (x: number, y: number): boolean => {
    if (x < 13 || x > 26) return y <= 19;
    const bottom =
      style === "sidePart"
        ? x < 21
          ? 14 + (x % 2)
          : 11
        : style === "spiky"
          ? 11 + (x % 3 === 0 ? 1 : 0)
          : 12 + (x % 3 === 1 ? 1 : 0);
    return y <= bottom;
  };
  const base = within(cap, fringe);
  switch (style) {
    case "short":
      return base;
    case "spiky":
      return union(base, spikes([13, 17, 21, 25], 1));
    case "long":
      return union(base, roundRect(9, 13, 4, 20, 2), roundRect(27, 13, 4, 20, 2));
    case "bun":
      return union(base, ellipse(20, 6, 3.6, 3));
    case "sidePart":
      return union(
        base,
        limb(
          [
            [13, 13],
            [19, 15],
          ],
          1.3,
        ),
      );
    case "curly":
      return union(
        within(union(cap, ...[11, 15, 20, 25, 29].map((x) => ellipse(x, 10, 3.4, 3.6))), fringe),
        ellipse(10.5, 16, 2.6, 4),
        ellipse(29.5, 16, 2.6, 4),
      );
  }
};

/** The whole head seen from behind, by style. */
const hairBackMask = (style: HairStyle): Mask => {
  const base = ellipse(20, 15, 9.6, 9.6);
  switch (style) {
    case "long":
      return union(base, roundRect(11, 16, 18, 18, 4));
    case "bun":
      return union(base, ellipse(20, 6, 3.6, 3));
    case "spiky":
      return union(base, spikes([13, 17, 21, 25], 1));
    case "curly":
      return union(base, ...[11, 15, 20, 25, 29].map((x) => ellipse(x, 10, 3.4, 3.6)));
    default:
      return base;
  }
};

const ears = (cxLeft: number, cxRight: number): Mask =>
  union(ellipse(cxLeft, 18, 1.6, 2.2), ellipse(cxRight, 18, 1.6, 2.2));

const headphoneBand: Mask = minus(ellipse(20, 13, 10.5, 9), ellipse(20, 13.5, 9, 8));

/** Head, face, hair and accessory, facing the viewer. */
export const headFront = (s: Surface, look: AvatarLook, dy: number, mood: Mood): void => {
  const brow = shade(look.hair, 0.9);
  s.shape(at(roundRect(18, 24, 4, 5, 1), dy), shade(look.skin, 0.88), { flat: true }); // neck
  s.shape(at(ears(11.8, 28.2), dy), look.skin, { rim: true });
  s.shape(at(ellipse(20, 17, 8.2, 8.6), dy), look.skin, { rim: true });
  if (mood === "puzzled") {
    s.rect(15, 18 + dy, 2, 1, INK);
    s.rect(23, 18 + dy, 2, 1, INK);
    s.rect(14, 15 + dy, 3, 1, brow);
    s.rect(23, 14 + dy, 3, 1, brow);
  } else {
    s.rect(15, 17 + dy, 2, 3, INK);
    s.rect(23, 17 + dy, 2, 3, INK);
    s.px(15, 17 + dy, WHITE);
    s.px(23, 17 + dy, WHITE);
    s.rect(14, 15 + dy, 3, 1, brow);
    s.rect(23, 15 + dy, 3, 1, brow);
  }
  s.px(20, 20 + dy, shade(look.skin, 0.82)); // nose
  s.px(14, 21 + dy, BLUSH);
  s.px(25, 21 + dy, BLUSH);
  if (mood === "happy") {
    s.rect(18, 22 + dy, 4, 1, MOUTH);
    s.rect(19, 23 + dy, 2, 1, MOUTH);
  } else s.rect(19, 22 + dy, 2, 1, MOUTH);
  if (look.accessory === "beard")
    s.shape(
      at(
        minus(
          within(ellipse(20, 20, 8, 6.2), (_x, y) => y >= 20),
          roundRect(18, 21, 4, 3, 1),
        ),
        dy,
      ),
      look.hair,
      { rim: true },
    );
  s.shape(at(hairFrontMask(look.style), dy), look.hair, { rim: true });
  if (look.accessory === "glasses") {
    for (const x of [14, 22]) {
      s.rect(x, 16 + dy, 4, 1, INK);
      s.rect(x, 20 + dy, 4, 1, INK);
      s.rect(x, 16 + dy, 1, 5, INK);
      s.rect(x + 3, 16 + dy, 1, 5, INK);
    }
    s.rect(18, 17 + dy, 4, 1, INK);
  }
  if (look.accessory === "headphones") {
    s.shape(at(headphoneBand, dy), METAL, { flat: true });
    s.shape(at(union(ellipse(10.8, 18, 2.4, 3.2), ellipse(29.2, 18, 2.4, 3.2)), dy), METAL, {
      rim: true,
    });
  }
};

/** The back of the head: hair over it, ears showing. */
export const headBack = (s: Surface, look: AvatarLook, dy: number): void => {
  s.shape(at(roundRect(18, 24, 4, 5, 1), dy), shade(look.skin, 0.85), { flat: true });
  s.shape(at(ears(11.8, 28.2), dy), look.skin, { rim: true });
  s.shape(at(hairBackMask(look.style), dy), look.hair, { rim: true });
  if (look.accessory === "headphones") s.shape(at(headphoneBand, dy), METAL, { flat: true });
};

/** The head in profile, facing right. */
export const headSide = (s: Surface, look: AvatarLook, dy: number): void => {
  s.shape(at(roundRect(18, 24, 4, 5, 1), dy), shade(look.skin, 0.88), { flat: true });
  s.shape(at(union(ellipse(21, 17, 7.8, 8.6), ellipse(28.4, 19.5, 1.3, 1.2)), dy), look.skin, {
    rim: true,
  });
  s.rect(25, 17 + dy, 2, 3, INK);
  s.px(25, 17 + dy, WHITE);
  s.rect(24, 15 + dy, 3, 1, shade(look.hair, 0.9));
  s.px(26, 22 + dy, MOUTH);
  s.px(24, 21 + dy, BLUSH);
  let hair: Mask = within(ellipse(20.5, 13.5, 9, 8.2), (x, y) => (x < 22 || y < 12) && y < 23);
  if (look.style === "long") hair = union(hair, roundRect(12, 14, 6, 20, 3));
  if (look.style === "bun") hair = union(hair, ellipse(14, 7, 3.4, 3));
  if (look.style === "spiky") hair = union(hair, spikes([15, 19, 23], -1));
  if (look.style === "curly") hair = union(hair, ellipse(13, 13, 3.6, 6));
  if (look.accessory === "beard")
    s.shape(
      at(
        within(ellipse(23, 20, 6, 5), (x, y) => y >= 20 && x > 18),
        dy,
      ),
      look.hair,
      { rim: true },
    );
  s.shape(at(hair, dy), look.hair, { rim: true });
  s.shape(at(ellipse(18.5, 18, 1.5, 2), dy), shade(look.skin, 0.92), { flat: true }); // the ear
  if (look.accessory === "glasses") s.rect(23, 16 + dy, 5, 1, INK);
  if (look.accessory === "headphones")
    s.shape(at(ellipse(18.5, 18, 2.6, 3.2), dy), METAL, { rim: true });
};
