import type { RoleId } from "@kdsah-hq/shared";
import { hashSeed } from "../layout/rng.js";
import { createSurface, type Surface } from "./draw.js";
import type { PixelImage } from "./image.js";
import { INK, ROLE_COLORS, SHOES, type Rgba } from "./palette.js";

/**
 * The office's people at 32×48 (the redesign, docs/plans/p4-redesign.md R1): a big head with a face,
 * a hair style, an outfit in the role's colours and an accessory, composed from parts and drawn in code
 * from our palette (original art, no third-party sheet). Shapes are filled first, then one ink outline
 * is traced around them; a 1 px gap between two parts becomes an ink line between them.
 */

export const AVATAR_W = 32;
export const AVATAR_H = 48;

const hex = (value: string): Rgba => {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
};

/** Lighter, toward warm white (a highlight). */
const lighten = (c: Rgba, f = 0.3): Rgba => [
  Math.round(c[0] + (246 - c[0]) * f),
  Math.round(c[1] + (240 - c[1]) * f),
  Math.round(c[2] + (228 - c[2]) * f),
  c[3],
];

/** Darker by a factor (shades are derived, so every colour has one). */
const shade = (c: Rgba, f = 0.78): Rgba => [
  Math.round(c[0] * f),
  Math.round(c[1] * f),
  Math.round(c[2] * f),
  c[3],
];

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
/** Trousers a step lighter than the ink outline, so legs read on any floor. */
const PANTS: Rgba = hex("#46507a");
const PANTS_SHADE: Rgba = hex("#353d5e");
const WHITE: Rgba = hex("#f6f0e4");
const MOUTH: Rgba = hex("#9a4a3a");
const METAL: Rgba = hex("#3a4060");
const TEA: Rgba = hex("#e09a3a");

const surface = (): Surface => createSurface(AVATAR_W, AVATAR_H);

/** The head, front: face, ears, eyes, mouth (dy moves the whole figure, e.g. a jump). */
const headFront = (
  s: Surface,
  look: AvatarLook,
  dy: number,
  mood: "calm" | "happy" | "puzzled",
) => {
  const skinShade = shade(look.skin, 0.88);
  s.rect(9, 7 + dy, 14, 14, look.skin);
  // Rounded corners.
  s.clear(9, 7 + dy);
  s.clear(22, 7 + dy);
  s.clear(9, 20 + dy);
  s.clear(22, 20 + dy);
  s.rect(10, 19 + dy, 12, 2, skinShade); // the jaw's shadow
  s.rect(8, 13 + dy, 1, 3, look.skin); // ears
  s.rect(23, 13 + dy, 1, 3, look.skin);
  if (mood === "puzzled") {
    s.rect(12, 15 + dy, 2, 1, INK);
    s.rect(18, 15 + dy, 2, 1, INK);
  } else {
    s.rect(12, 14 + dy, 2, 2, INK);
    s.rect(18, 14 + dy, 2, 2, INK);
    s.px(12, 14 + dy, WHITE);
    s.px(18, 14 + dy, WHITE);
  }
  if (mood === "happy") s.rect(14, 17 + dy, 4, 2, MOUTH);
  else s.rect(15, 18 + dy, 2, 1, MOUTH);
};

/** The hair over a front head. */
const hairFront = (s: Surface, look: AvatarLook, dy: number): void => {
  const c = look.hair;
  const hs = shade(c);
  s.rect(10, 5 + dy, 12, 1, c);
  s.rect(9, 6 + dy, 14, 4, c);
  s.rect(9, 10 + dy, 2, 3, c); // sideburns
  s.rect(21, 10 + dy, 2, 3, c);
  s.rect(12, 6 + dy, 5, 1, lighten(c)); // the shine
  switch (look.style) {
    case "short":
      s.rect(11, 10 + dy, 4, 1, c);
      s.rect(17, 10 + dy, 4, 1, c);
      break;
    case "spiky":
      for (const x of [10, 13, 16, 19]) s.rect(x, 3 + dy, 2, 2, c);
      s.rect(10, 10 + dy, 12, 1, hs);
      break;
    case "long":
      s.rect(7, 8 + dy, 2, 16, c);
      s.rect(23, 8 + dy, 2, 16, c);
      s.rect(10, 10 + dy, 12, 1, c);
      break;
    case "bun":
      s.rect(13, 3 + dy, 6, 3, c);
      s.rect(14, 3 + dy, 4, 1, hs);
      s.rect(11, 10 + dy, 3, 1, c);
      break;
    case "sidePart":
      s.rect(9, 10 + dy, 9, 1, c);
      s.rect(9, 11 + dy, 5, 1, c);
      s.px(17, 6 + dy, hs);
      break;
    case "curly":
      for (const x of [9, 12, 15, 18, 21]) s.rect(x, 4 + dy, 2, 2, c);
      s.rect(7, 8 + dy, 2, 7, c);
      s.rect(23, 8 + dy, 2, 7, c);
      s.rect(10, 10 + dy, 3, 1, c);
      s.rect(19, 10 + dy, 3, 1, c);
      break;
  }
};

/** The accessory over a front face. */
const accessoryFront = (s: Surface, look: AvatarLook, dy: number): void => {
  switch (look.accessory) {
    case "glasses":
      for (const x of [11, 17]) {
        s.rect(x, 13 + dy, 4, 1, INK);
        s.rect(x, 16 + dy, 4, 1, INK);
        s.rect(x, 13 + dy, 1, 4, INK);
        s.rect(x + 3, 13 + dy, 1, 4, INK);
      }
      s.rect(15, 14 + dy, 2, 1, INK);
      break;
    case "headphones":
      s.rect(9, 4 + dy, 14, 1, METAL);
      s.rect(7, 12 + dy, 2, 5, METAL);
      s.rect(23, 12 + dy, 2, 5, METAL);
      break;
    case "beard":
      s.rect(10, 18 + dy, 4, 3, look.hair);
      s.rect(18, 18 + dy, 4, 3, look.hair);
      s.rect(12, 20 + dy, 8, 1, look.hair);
      break;
    case "none":
      break;
  }
};

/** Torso and neck, front or back (dy moves it). */
const torso = (s: Surface, look: AvatarLook, dy: number, front: boolean): void => {
  s.rect(14, 21 + dy, 4, 1, shade(look.skin, 0.85)); // neck
  s.rect(10, 22 + dy, 12, 11, look.shirt);
  s.rect(20, 23 + dy, 2, 10, look.shirtShade);
  s.rect(10, 32 + dy, 12, 1, look.shirtShade); // the hem
  s.rect(11, 23 + dy, 1, 8, lighten(look.shirt, 0.25));
  if (front) {
    s.px(14, 22 + dy, WHITE); // collar
    s.px(17, 22 + dy, WHITE);
    s.rect(15, 23 + dy, 2, 1, look.shirtShade);
  }
};

/** An arm hanging down at x (3 wide), sleeve then hand; `lift` raises it (a walking swing). */
const armDown = (s: Surface, look: AvatarLook, x: number, dy: number, lift = 0): void => {
  s.rect(x, 23 + dy - lift, 3, 8, look.shirt);
  s.rect(x, 31 + dy - lift, 3, 2, look.skin);
};

/** An arm raised beside the head: sleeve from the shoulder up, the hand on top. */
const armUp = (s: Surface, look: AvatarLook, x: number, top: number, dy: number): void => {
  // The shoulder joins the torso, then the sleeve rises beside the head.
  if (x > 16) s.rect(22, 22 + dy, x + 3 - 22, 3, look.shirt);
  else s.rect(x, 22 + dy, 10 - x, 3, look.shirt);
  s.rect(x, top + 3 + dy, 3, 22 - top - 3, look.shirt);
  s.rect(x + (x > 16 ? 2 : 0), top + 4 + dy, 1, 22 - top - 4, look.shirtShade);
  s.rect(x, top + dy, 3, 3, look.skin);
};

/** Legs and shoes; `step` -1/0/1 lifts the left or the right foot. */
const legs = (s: Surface, dy: number, step: -1 | 0 | 1): void => {
  s.rect(11, 33 + dy, 10, 3, PANTS);
  const left = step === -1 ? 1 : 0;
  const right = step === 1 ? 1 : 0;
  s.rect(11, 36 + dy, 4, 6 - left, PANTS);
  s.rect(17, 36 + dy, 4, 6 - right, PANTS);
  s.rect(14, 36 + dy, 1, 6 - left, PANTS_SHADE);
  s.rect(20, 36 + dy, 1, 6 - right, PANTS_SHADE);
  s.rect(10, 42 + dy - left, 5, 2, SHOES);
  s.rect(17, 42 + dy - right, 5, 2, SHOES);
};

const shadowUnder = (s: Surface, w = 14): void => {
  const x = 16 - w / 2;
  for (let xx = x + 1; xx < x + w - 1; xx += 1) s.px(xx, 46, SHADOW);
  for (let xx = x + 3; xx < x + w - 3; xx += 1) s.px(xx, 45, SHADOW);
};

/** The back of the head: all hair, ears showing. */
const headBack = (s: Surface, look: AvatarLook, dy: number): void => {
  s.rect(9, 7 + dy, 14, 14, look.skin);
  s.clear(9, 7 + dy);
  s.clear(22, 7 + dy);
  s.rect(8, 13 + dy, 1, 3, look.skin);
  s.rect(23, 13 + dy, 1, 3, look.skin);
  s.rect(10, 5 + dy, 12, 1, look.hair);
  s.rect(9, 6 + dy, 14, 13, look.hair);
  s.rect(10, 19 + dy, 12, 1, shade(look.hair));
  if (look.style === "long") s.rect(9, 19 + dy, 14, 6, look.hair);
  if (look.style === "bun") s.rect(13, 3 + dy, 6, 3, look.hair);
  if (look.style === "spiky") for (const x of [10, 13, 16, 19]) s.rect(x, 3 + dy, 2, 2, look.hair);
  if (look.style === "curly")
    for (const x of [9, 12, 15, 18, 21]) s.rect(x, 4 + dy, 2, 2, look.hair);
  if (look.accessory === "headphones") s.rect(9, 4 + dy, 14, 1, METAL);
};

/** The head in profile, facing right. */
const headSide = (s: Surface, look: AvatarLook, dy: number): void => {
  s.rect(10, 7 + dy, 13, 14, look.skin);
  s.clear(10, 7 + dy);
  s.clear(22, 7 + dy);
  s.clear(10, 20 + dy);
  s.clear(22, 20 + dy);
  s.px(23, 15 + dy, look.skin); // nose
  s.rect(19, 14 + dy, 2, 2, INK);
  s.px(19, 14 + dy, WHITE);
  s.px(21, 18 + dy, MOUTH);
  s.rect(10, 5 + dy, 11, 1, look.hair);
  s.rect(10, 6 + dy, 13, 4, look.hair);
  s.rect(10, 10 + dy, 6, 8, look.hair);
  s.rect(14, 12 + dy, 2, 3, look.skin); // the ear inside the hair
  if (look.style === "long") s.rect(9, 10 + dy, 5, 14, look.hair);
  if (look.style === "bun") s.rect(9, 3 + dy, 5, 3, look.hair);
  if (look.style === "spiky") for (const x of [11, 14, 17]) s.rect(x, 3 + dy, 2, 2, look.hair);
  if (look.style === "curly") s.rect(8, 7 + dy, 3, 9, look.hair);
  if (look.accessory === "glasses") s.rect(18, 13 + dy, 4, 1, INK);
  if (look.accessory === "headphones") s.rect(13, 11 + dy, 3, 5, METAL);
  if (look.accessory === "beard") s.rect(16, 18 + dy, 6, 3, look.hair);
};

const front = (s: Surface, look: AvatarLook, dy: number, mood: "calm" | "happy" | "puzzled") => {
  headFront(s, look, dy, mood);
  hairFront(s, look, dy);
  accessoryFront(s, look, dy);
};

/** One frame of an agent's look in a pose. */
export const avatarImage = (look: AvatarLook, pose: AvatarPose): PixelImage => {
  const s = surface();
  switch (pose) {
    case "down":
    case "downWalk1":
    case "downWalk2": {
      const step = pose === "downWalk1" ? -1 : pose === "downWalk2" ? 1 : 0;
      torso(s, look, 0, true);
      armDown(s, look, 6, 0, step === 1 ? 1 : 0);
      armDown(s, look, 23, 0, step === -1 ? 1 : 0);
      legs(s, 0, step);
      front(s, look, 0, "calm");
      break;
    }
    case "up":
    case "upWalk1":
    case "upWalk2": {
      const step = pose === "upWalk1" ? -1 : pose === "upWalk2" ? 1 : 0;
      torso(s, look, 0, false);
      armDown(s, look, 6, 0, step === 1 ? 1 : 0);
      armDown(s, look, 23, 0, step === -1 ? 1 : 0);
      legs(s, 0, step);
      headBack(s, look, 0);
      break;
    }
    case "side":
    case "sideWalk1":
    case "sideWalk2": {
      s.rect(15, 21, 4, 1, shade(look.skin, 0.85));
      s.rect(12, 22, 9, 11, look.shirt);
      s.rect(12, 23, 2, 10, look.shirtShade);
      s.rect(12, 33, 8, 3, PANTS);
      if (pose === "side") {
        s.rect(13, 36, 6, 6, PANTS);
        s.rect(13, 42, 8, 2, SHOES);
      } else {
        const a = pose === "sideWalk1";
        s.rect(a ? 11 : 15, 36, 4, 6, PANTS);
        s.rect(a ? 16 : 12, 36, 4, 5, shade(PANTS));
        s.rect(a ? 10 : 15, 42, 6, 2, SHOES);
        s.rect(a ? 16 : 11, 41, 5, 2, SHOES);
      }
      s.rect(15, 23, 3, 8, look.shirtShade);
      s.rect(15, 31, 3, 2, look.skin);
      headSide(s, look, 0);
      break;
    }
    case "sitType1":
    case "sitType2": {
      // Seated at a desk, seen from behind: the chair and the desk hide the legs.
      const dy = 6;
      torso(s, look, dy, false);
      const tap = pose === "sitType2" ? 1 : 0;
      s.rect(7, 24 + dy, 3, 5, look.shirt);
      s.rect(22, 24 + dy, 3, 5, look.shirt);
      s.rect(8, 29 + dy - tap, 3, 2, look.skin);
      s.rect(21, 29 + dy + tap - 1, 3, 2, look.skin);
      headBack(s, look, dy);
      break;
    }
    case "sitChai": {
      // On the lounge sofa, facing the room, a cup in both hands.
      const dy = 4;
      torso(s, look, dy, true);
      s.rect(7, 23 + dy, 3, 6, look.shirt);
      s.rect(22, 23 + dy, 3, 6, look.shirt);
      s.rect(10, 29 + dy, 3, 2, look.skin);
      s.rect(19, 29 + dy, 3, 2, look.skin);
      s.rect(13, 28 + dy, 6, 4, WHITE); // the cup
      s.rect(14, 28 + dy, 4, 1, TEA);
      s.rect(10, 33 + dy, 12, 4, PANTS); // thighs toward the viewer
      s.rect(10, 37 + dy, 5, 2, SHOES);
      s.rect(17, 37 + dy, 5, 2, SHOES);
      front(s, look, dy, "calm");
      break;
    }
    case "wave1":
    case "wave2": {
      torso(s, look, 0, true);
      armDown(s, look, 6, 0);
      const x = pose === "wave1" ? 25 : 26;
      armUp(s, look, x, pose === "wave1" ? 8 : 9, 0);
      legs(s, 0, 0);
      front(s, look, 0, "happy");
      break;
    }
    case "handUp": {
      torso(s, look, 0, true);
      armDown(s, look, 6, 0);
      armUp(s, look, 25, 4, 0);
      legs(s, 0, 0);
      front(s, look, 0, "calm");
      break;
    }
    case "celebrate": {
      const dy = -1;
      torso(s, look, dy, true);
      armUp(s, look, 4, 6, dy);
      armUp(s, look, 25, 6, dy);
      legs(s, dy, 0);
      front(s, look, dy, "happy");
      break;
    }
    case "scratch": {
      torso(s, look, 0, true);
      armDown(s, look, 6, 0);
      s.rect(22, 22, 4, 3, look.shirt); // shoulder, then the forearm bent up to the head
      s.rect(24, 13, 3, 10, look.shirt);
      s.rect(25, 14, 1, 8, look.shirtShade);
      s.rect(22, 10, 3, 3, look.skin);
      legs(s, 0, 0);
      front(s, look, 0, "puzzled");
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
