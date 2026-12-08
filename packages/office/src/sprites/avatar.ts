import type { RoleId } from "@kdsah-hq/shared";
import { hashSeed } from "../layout/rng.js";
import {
  createSurface,
  ellipse,
  hex,
  limb,
  minus,
  roundRect,
  shade,
  union,
  within,
  type Mask,
  type Surface,
} from "./draw.js";
import type { PixelImage } from "./image.js";
import { INK, ROLE_COLORS, type Rgba } from "./palette.js";

/**
 * The office's people at 40×60 (the redesign, docs/plans/p4-redesign.md R1): a round head with a face,
 * a hair style with volume, an outfit in the role's colours and an accessory. Every part is a rounded
 * shape lit from the top left (light, base, shade and its own deep outline); one ink outline is traced
 * around the figure last. Drawn in code from our palette: original art, no third-party sheet.
 */

export const AVATAR_W = 40;
export const AVATAR_H = 60;

export const AVATAR_SKINS: readonly Rgba[] = [
  "#f6d5b8",
  "#eebf95",
  "#d9a273",
  "#b97d50",
  "#8f5a37",
  "#6b4128",
].map(hex);
export const AVATAR_HAIRS: readonly Rgba[] = [
  "#2b1d14",
  "#4a2f1d",
  "#7a4a26",
  "#c58b3a",
  "#1c1c24",
  "#8a8f9a",
].map(hex);
export const HAIR_STYLES = ["short", "spiky", "long", "bun", "sidePart", "curly"] as const;
export type HairStyle = (typeof HAIR_STYLES)[number];
export const ACCESSORIES = ["none", "glasses", "headphones", "beard"] as const;
export type Accessory = (typeof ACCESSORIES)[number];

export const AVATAR_POSES = [
  "down",
  "downWalk1",
  "downWalk2",
  "up",
  "upWalk1",
  "upWalk2",
  "side",
  "sideWalk1",
  "sideWalk2",
  "sitType1",
  "sitType2",
  "sitChai",
  "wave1",
  "wave2",
  "handUp",
  "celebrate",
  "scratch",
] as const;
export type AvatarPose = (typeof AVATAR_POSES)[number];

export interface AvatarLook {
  skin: Rgba;
  hair: Rgba;
  style: HairStyle;
  accessory: Accessory;
  shirt: Rgba;
  shirtShade: Rgba;
}

const pick = <T>(list: readonly T[], n: number): T => {
  const item = list[((n % list.length) + list.length) % list.length];
  if (item === undefined) throw new Error("empty list");
  return item;
};

/**
 * An agent's look, from its id (the same agent always looks the same; different agents differ) and its
 * role (the outfit's colours; status is never read from them).
 */
export const avatarLookOf = (agentId: string, role: RoleId): AvatarLook => {
  const h = hashSeed(agentId);
  const colors = ROLE_COLORS[role];
  return {
    skin: pick(AVATAR_SKINS, h),
    hair: pick(AVATAR_HAIRS, h >>> 3),
    style: pick(HAIR_STYLES, h >>> 6),
    accessory: pick(ACCESSORIES, h >>> 9),
    shirt: colors.shirt,
    shirtShade: colors.shade,
  };
};

const SHADOW: Rgba = [INK[0], INK[1], INK[2], 70];
const WHITE: Rgba = hex("#f6f0e4");
const MOUTH: Rgba = hex("#9a4a3a");
const BLUSH: Rgba = hex("#e89a86");
const METAL: Rgba = hex("#3a4060");
const TEA: Rgba = hex("#e09a3a");
const PANTS: Rgba = hex("#46507a");
const SHOES: Rgba = hex("#2a2f4a");

const surface = (): Surface => createSurface(AVATAR_W, AVATAR_H);
type Mood = "calm" | "happy" | "puzzled";
type Point = [number, number];

/** Shifts a mask down by dy (a seated or jumping figure). */
const at =
  (m: Mask, dy: number): Mask =>
  (x, y) =>
    m(x, y - dy);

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
const headFront = (s: Surface, look: AvatarLook, dy: number, mood: Mood): void => {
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
const headBack = (s: Surface, look: AvatarLook, dy: number): void => {
  s.shape(at(roundRect(18, 24, 4, 5, 1), dy), shade(look.skin, 0.85), { flat: true });
  s.shape(at(ears(11.8, 28.2), dy), look.skin, { rim: true });
  s.shape(at(hairBackMask(look.style), dy), look.hair, { rim: true });
  if (look.accessory === "headphones") s.shape(at(headphoneBand, dy), METAL, { flat: true });
};

/** The head in profile, facing right. */
const headSide = (s: Surface, look: AvatarLook, dy: number): void => {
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

/** The torso facing the viewer or away, with the hips. */
const torso = (s: Surface, look: AvatarLook, dy: number, front: boolean): void => {
  s.shape(at(roundRect(12, 27, 16, 17, 5), dy), look.shirt, { rim: true });
  s.shape(at(roundRect(13, 41, 14, 5, 2), dy), PANTS, { rim: true });
  if (front) {
    // An open collar: a small V of skin.
    s.rect(19, 28 + dy, 2, 2, look.skin);
    s.px(18, 28 + dy, shade(look.shirt, 0.6));
    s.px(21, 28 + dy, shade(look.shirt, 0.6));
  }
};

/** A sleeved arm along points, ending in a hand. */
const arm = (s: Surface, look: AvatarLook, points: readonly Point[], dy = 0): void => {
  const moved = points.map(([x, y]): Point => [x, y + dy]);
  s.shape(limb(moved, 2.3), look.shirt, { rim: true });
  const hand = moved[moved.length - 1];
  if (hand !== undefined) s.shape(ellipse(hand[0], hand[1] + 1.6, 2.4, 2.3), look.skin);
};

/** Legs and shoes; step lifts the left (-1) or right (1) foot. */
const legs = (s: Surface, dy: number, step: -1 | 0 | 1): void => {
  const l = step === -1 ? 1.5 : 0;
  const r = step === 1 ? 1.5 : 0;
  const leg = (x0: number, x1: number, lift: number): Mask =>
    limb(
      [
        [x0, 45],
        [x1, 52 - lift],
      ],
      2.6,
    );
  s.shape(at(leg(17, 16.5, l), dy), PANTS, { rim: true });
  s.shape(at(leg(23, 23.5, r), dy), PANTS, { rim: true });
  s.shape(at(ellipse(16, 54 - l, 3.4, 1.9), dy), SHOES, { rim: true });
  s.shape(at(ellipse(24, 54 - r, 3.4, 1.9), dy), SHOES, { rim: true });
};

const shadowUnder = (s: Surface): void => {
  const m = ellipse(20, 57.5, 9, 1.6);
  for (let y = 54; y < AVATAR_H; y += 1)
    for (let x = 0; x < AVATAR_W; x += 1) if (m(x, y)) s.px(x, y, SHADOW);
};

const ARM_LEFT_DOWN: Point[] = [
  [12.5, 30],
  [11, 36],
  [11, 41],
];
const ARM_RIGHT_DOWN: Point[] = [
  [27.5, 30],
  [29, 36],
  [29, 41],
];

/** Side view: the far leg, the body, the near leg and the arm, for standing or a step. */
const sideFigure = (s: Surface, look: AvatarLook, pose: AvatarPose): void => {
  const walk = pose !== "side";
  const a = pose === "sideWalk1";
  const far: Point[] = !walk
    ? [
        [19.5, 45],
        [19.5, 52],
      ]
    : a
      ? [
          [19, 45],
          [15, 52],
        ]
      : [
          [20, 45],
          [24, 52],
        ];
  const near: Point[] = !walk
    ? [
        [20.5, 45],
        [20.5, 52],
      ]
    : a
      ? [
          [21, 45],
          [25, 52],
        ]
      : [
          [20, 45],
          [16, 52],
        ];
  const footX = (leg: Point[]): number => (leg[1]?.[0] ?? 20) + 1;
  s.shape(limb(far, 2.6), shade(PANTS, 0.85), { rim: true });
  s.shape(ellipse(footX(far), 54, 3.4, 1.9), SHOES, { rim: true });
  s.shape(roundRect(15, 27, 11, 17, 4), look.shirt, { rim: true });
  s.shape(roundRect(15, 41, 10, 5, 2), PANTS, { rim: true });
  s.shape(limb(near, 2.6), PANTS, { rim: true });
  s.shape(ellipse(footX(near), 54, 3.4, 1.9), SHOES, { rim: true });
  const swing: Point[] = !walk
    ? [
        [20, 30],
        [20.5, 36],
        [20.5, 41],
      ]
    : a
      ? [
          [20, 30],
          [18, 36],
          [16.5, 40],
        ]
      : [
          [20, 30],
          [22, 36],
          [23.5, 40],
        ];
  arm(s, look, swing);
  headSide(s, look, 0);
};

/** One frame of an agent's look in a pose. */
export const avatarImage = (look: AvatarLook, pose: AvatarPose): PixelImage => {
  const s = surface();
  switch (pose) {
    case "down":
    case "downWalk1":
    case "downWalk2": {
      const step = pose === "downWalk1" ? -1 : pose === "downWalk2" ? 1 : 0;
      legs(s, 0, step);
      torso(s, look, 0, true);
      arm(
        s,
        look,
        step === 1
          ? [
              [12.5, 30],
              [11.5, 35],
              [12, 40],
            ]
          : ARM_LEFT_DOWN,
      );
      arm(
        s,
        look,
        step === -1
          ? [
              [27.5, 30],
              [28.5, 35],
              [28, 40],
            ]
          : ARM_RIGHT_DOWN,
      );
      headFront(s, look, 0, "calm");
      break;
    }
    case "up":
    case "upWalk1":
    case "upWalk2": {
      const step = pose === "upWalk1" ? -1 : pose === "upWalk2" ? 1 : 0;
      legs(s, 0, step);
      torso(s, look, 0, false);
      arm(s, look, ARM_LEFT_DOWN, step === 1 ? -1 : 0);
      arm(s, look, ARM_RIGHT_DOWN, step === -1 ? -1 : 0);
      headBack(s, look, 0);
      break;
    }
    case "side":
    case "sideWalk1":
    case "sideWalk2":
      sideFigure(s, look, pose);
      break;
    case "sitType1":
    case "sitType2": {
      // Seated at a desk, seen from behind: the chair and the desk hide the legs and the hands.
      const dy = 6;
      const tap = pose === "sitType2" ? 1 : 0;
      torso(s, look, dy, false);
      arm(
        s,
        look,
        [
          [12.5, 30 + tap],
          [10.5, 35],
          [12, 38],
        ],
        dy,
      );
      arm(
        s,
        look,
        [
          [27.5, 31 - tap],
          [29.5, 35],
          [28, 38],
        ],
        dy,
      );
      headBack(s, look, dy);
      break;
    }
    case "sitChai": {
      // On the lounge sofa, facing the room, a cup held in both hands.
      const dy = 5;
      s.shape(roundRect(13, 46, 14, 5, 2), PANTS, { rim: true }); // thighs toward the viewer
      s.shape(ellipse(16, 52, 3.2, 1.8), SHOES, { rim: true });
      s.shape(ellipse(24, 52, 3.2, 1.8), SHOES, { rim: true });
      torso(s, look, dy, true);
      arm(
        s,
        look,
        [
          [12.5, 30],
          [12, 35],
          [16, 37],
        ],
        dy,
      );
      arm(
        s,
        look,
        [
          [27.5, 30],
          [28, 35],
          [24, 37],
        ],
        dy,
      );
      s.shape(roundRect(17, 37 + dy, 6, 6, 1), WHITE, { rim: true }); // the cup
      s.rect(18, 38 + dy, 4, 1, TEA);
      headFront(s, look, dy, "calm");
      break;
    }
    case "wave1":
    case "wave2": {
      legs(s, 0, 0);
      torso(s, look, 0, true);
      arm(s, look, ARM_LEFT_DOWN);
      arm(s, look, [[27.5, 30], [31.5, 25], pose === "wave1" ? [32.5, 15] : [35, 16]]);
      headFront(s, look, 0, "happy");
      break;
    }
    case "handUp": {
      legs(s, 0, 0);
      torso(s, look, 0, true);
      arm(s, look, ARM_LEFT_DOWN);
      arm(s, look, [
        [27.5, 30],
        [30.5, 21],
        [30.5, 10],
      ]);
      headFront(s, look, 0, "calm");
      break;
    }
    case "celebrate": {
      const dy = -1;
      legs(s, dy, 0);
      torso(s, look, dy, true);
      arm(
        s,
        look,
        [
          [12.5, 30],
          [8.5, 22],
          [7.5, 12],
        ],
        dy,
      );
      arm(
        s,
        look,
        [
          [27.5, 30],
          [31.5, 22],
          [32.5, 12],
        ],
        dy,
      );
      headFront(s, look, dy, "happy");
      break;
    }
    case "scratch": {
      legs(s, 0, 0);
      torso(s, look, 0, true);
      arm(s, look, ARM_LEFT_DOWN);
      headFront(s, look, 0, "puzzled");
      // Drawn after the head: the hand rests on the hair.
      arm(s, look, [
        [27.5, 30],
        [32.5, 24],
        [28.5, 13],
      ]);
      break;
    }
  }
  s.outline();
  // The shadow is drawn after the outline, so it is never outlined itself.
  if (pose !== "sitType1" && pose !== "sitType2" && pose !== "sitChai") shadowUnder(s);
  return s.img;
};

/** The atlas frame name of one look and pose: `av:<agentId>:<pose>`. */
export const avatarFrameName = (agentId: string, pose: AvatarPose): string =>
  `av:${agentId}:${pose}`;
