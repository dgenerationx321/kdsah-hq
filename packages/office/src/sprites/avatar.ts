import { createSurface, ellipse, limb, roundRect, shade, type Mask, type Surface } from "./draw.js";
import type { PixelImage } from "./image.js";
import {
  AVATAR_H,
  AVATAR_W,
  PANTS,
  SHADOW,
  SHOES,
  TEA,
  WHITE,
  at,
  type AvatarLook,
  type AvatarPose,
  type Point,
} from "./avatar-look.js";
import { headBack, headFront, headSide } from "./avatar-head.js";

export * from "./avatar-look.js";

/**
 * The office's people at 40×60 (the redesign, docs/plans/p4-redesign.md R1): a round head with a face,
 * a hair style with volume, an outfit in the role's colours and an accessory. Every part is a rounded
 * shape lit from the top left (light, base, shade and its own deep outline); one ink outline is traced
 * around the figure last. Drawn in code from our palette: original art, no third-party sheet.
 */

const surface = (): Surface => createSurface(AVATAR_W, AVATAR_H);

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
