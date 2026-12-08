import type { RoleId } from "@kdsah-hq/shared";
import { hashSeed } from "../layout/rng.js";
import { hex, type Mask } from "./draw.js";
import { INK, ROLE_COLORS, type Rgba } from "./palette.js";

/** The people's sizes, looks and poses (the redesign, docs/plans/p4-redesign.md R1). */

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

export const SHADOW: Rgba = [INK[0], INK[1], INK[2], 70];
export const WHITE: Rgba = hex("#f6f0e4");
export const MOUTH: Rgba = hex("#9a4a3a");
export const BLUSH: Rgba = hex("#e89a86");
export const METAL: Rgba = hex("#3a4060");
export const TEA: Rgba = hex("#e09a3a");
export const PANTS: Rgba = hex("#46507a");
export const SHOES: Rgba = hex("#2a2f4a");

export type Mood = "calm" | "happy" | "puzzled";
export type Point = [number, number];

/** Shifts a mask down by dy (a seated or jumping figure). */
export const at =
  (m: Mask, dy: number): Mask =>
  (x, y) =>
    m(x, y - dy);
