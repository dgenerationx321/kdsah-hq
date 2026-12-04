import type { RoleId } from "@kdsah-hq/shared";

/**
 * The office's own palette (§1.15: ink navy, marigold, mint, coral, warm off-white, cozy wood). Pixel art
 * keeps its colours in both themes; the canvas around it follows the theme tokens.
 */
export type Rgba = readonly [number, number, number, number];

const hex = (value: string): Rgba => {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
};

/** The outline colour, ink navy. */
export const INK: Rgba = hex("#1b1f3a");

/** The fixed letters used by the props and agents. */
export const COLORS: Readonly<Record<string, Rgba>> = {
  o: hex("#1b1f3a"), // outline, ink navy
  e: hex("#1b1f3a"), // eyes
  w: hex("#f6f0e4"), // warm white
  W: hex("#b9824f"), // wood
  v: hex("#d6a46c"), // wood highlight
  d: hex("#7f5532"), // wood dark (desk edge)
  K: hex("#3a4060"), // metal / dark grey
  G: hex("#3fae7d"), // screen
  g: hex("#8fe0b4"), // screen highlight
  R: hex("#c9573f"), // chair
  r: hex("#e07a5f"), // chair highlight
  L: hex("#3f8f5a"), // leaf
  l: hex("#7cc48a"), // leaf highlight
  T: hex("#c0673d"), // pot
  t: hex("#de8a5c"), // pot highlight
  S: hex("#4f6d9a"), // sofa
  s: hex("#7090c0"), // sofa highlight
  B: hex("#4a78b8"), // book blue
  b: hex("#7aa4dc"),
  N: hex("#e09a3a"), // book marigold
  n: hex("#f2c070"),
  P: hex("#c99a5b"), // parcel cardboard
  p: hex("#8a6235"), // parcel tape
  X: hex("#e0604f"), // alert coral
};

/** Agent letters: skin, hair, shirt, shirt shade and accessory come from the role and variant. */
export const PANTS: Rgba = hex("#2f3550");
export const SHOES: Rgba = hex("#1b1f3a");

export const SKINS: readonly Rgba[] = ["#f1c7a3", "#d9a273", "#a86b45", "#7a4a2e"].map(hex);
export const HAIRS: readonly Rgba[] = ["#2b1d14", "#5a3a22", "#c58b3a", "#1c1c24", "#8a8f9a"].map(
  hex,
);
/** When a list index is out of range (never, with the modulo used): the first entries. */
export const DEFAULT_SKIN: Rgba = hex("#f1c7a3");
export const DEFAULT_HAIR: Rgba = hex("#2b1d14");

/** Each role's shirt, its shade and its accessory colour (status never by colour alone: roles also differ by marks). */
export const ROLE_COLORS: Readonly<Record<RoleId, { shirt: Rgba; shade: Rgba; accessory: Rgba }>> =
  {
    lead: { shirt: hex("#f2a53a"), shade: hex("#c47f1c"), accessory: hex("#3a4060") },
    pm: { shirt: hex("#7cc6a4"), shade: hex("#4f9c7a"), accessory: hex("#f6f0e4") },
    "frontend-dev": { shirt: hex("#5b8def"), shade: hex("#3d68c0"), accessory: hex("#f2a53a") },
    "backend-dev": { shirt: hex("#4a6f8a"), shade: hex("#334f66"), accessory: hex("#3a4060") },
    qa: { shirt: hex("#3fb8b0"), shade: hex("#2a8a84"), accessory: hex("#c0c6d8") },
    // Not the alert coral or the lamp amber: a role is never read as a status.
    "security-engineer": {
      shirt: hex("#6f5a8a"),
      shade: hex("#52426a"),
      accessory: hex("#f2c070"),
    },
    reviewer: { shirt: hex("#8c7a5b"), shade: hex("#665840"), accessory: hex("#f6f0e4") },
  };

export const VARIANTS = 3;

/**
 * Furniture variants are palette swaps of one drawing (decor variety, ADR 0058): each entry replaces
 * the named letters. Index 0 is the drawing's own colours.
 */
export const PROP_VARIANTS: Readonly<Record<string, readonly Readonly<Record<string, Rgba>>[]>> = {
  desk: [
    {},
    { W: hex("#8f6a4a"), v: hex("#b48a62"), d: hex("#5e4228") },
    { W: hex("#c9b08a"), v: hex("#e2cfaa"), d: hex("#957a58") },
  ],
  chair: [{}, { R: hex("#4a78b8"), r: hex("#7aa4dc") }, { R: hex("#3f8f5a"), r: hex("#7cc48a") }],
  plant: [
    {},
    { L: hex("#2f7a6a"), l: hex("#5fb8a0") },
    { L: hex("#5a8f3f"), l: hex("#9cc46a"), T: hex("#4a78b8"), t: hex("#7aa4dc") },
  ],
  shelf: [{}, { B: hex("#c9573f"), b: hex("#e07a5f") }, { N: hex("#3f8f5a"), n: hex("#7cc48a") }],
  sofa: [{}, { S: hex("#8a5a35"), s: hex("#b9824f") }],
  serverRack: [{}, { g: hex("#f2a53a") }],
};

/** Floors, walls and fixed surfaces. */
export const SURFACES = {
  floor: [hex("#cfc3ad"), hex("#c3b69e")] as const,
  carpet: [hex("#5d6f9c"), hex("#54658f")] as const,
  tile: [hex("#dfe3e8"), hex("#cdd3da")] as const,
  wood: [hex("#b98c5e"), hex("#b28657")] as const,
  woodSeam: hex("#9a7048"),
  wallTop: hex("#3a4060"),
  wallFace: hex("#5a628a"),
  wallLine: hex("#2a2f4a"),
  door: hex("#8a5a35"),
  belt: hex("#4a4f63"),
  beltLine: hex("#2a2f40"),
  beltRoller: hex("#8a90a6"),
  board: hex("#f6f0e4"),
  boardLine: hex("#9aa4c0"),
  bench: hex("#c0c6d8"),
  counter: hex("#7f5532"),
  counterTop: hex("#d6a46c"),
  cup: hex("#f6f0e4"),
  chai: hex("#c47f1c"),
  lampAmber: hex("#f2a53a"),
  lampGreen: hex("#3fae7d"),
  lampRed: hex("#e0604f"),
  lampOff: hex("#3a4060"),
  meter: hex("#2a2f4a"),
  meterOk: hex("#3fae7d"),
  meterHot: hex("#e0604f"),
  rugs: [hex("#c9573f"), hex("#3f8f5a"), hex("#4a78b8")],
  rugEdge: hex("#f2c070"),
} as const;
