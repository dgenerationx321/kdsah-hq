/**
 * The design tokens (docs/plans/phase-3.md §2, full-project.md §1.15): the only place raw colours live.
 * Three layers — primitives (the palette), semantic tokens per theme, component tokens — from which the
 * stylesheet is generated at build time (`./css.ts`). Components use semantic or component tokens only.
 */

/** The palette: ink navy, marigold, mint, coral, warm off-white, and the steps between. */
export const primitives = {
  /** The hard shadow under HUD panels and pressed keys in the dark theme (ink on ink would vanish). */
  black: "#000000",
  ink950: "#0E1424",
  ink900: "#151C30",
  ink800: "#1D2742",
  ink700: "#2C3758",
  ink500: "#64709A",
  ink100: "#141B2F",
  paper50: "#FBF7F0",
  paper0: "#FFFFFF",
  paper100: "#F3ECE0",
  paper300: "#D9CEBC",
  paper500: "#857A68",
  offwhite: "#F4EFE6",
  offwhiteMuted: "#B8B0A3",
  slate600: "#585E6E",
  marigold: "#F2A53A",
  marigoldDeep: "#9A5800",
  mint: "#5ED3A5",
  mintDeep: "#1A7350",
  coral: "#F2735B",
  coralDeep: "#B33A25",
  sky: "#86B6E8",
  skyDeep: "#2A5F95",
} as const;

export type Primitive = keyof typeof primitives;

/** Semantic roles; every theme gives each one a primitive. */
export const SEMANTIC = [
  "bg",
  "surface",
  "raised",
  "border",
  "border-input",
  "text",
  "text-muted",
  "accent",
  "on-accent",
  "ok",
  "danger",
  "on-danger",
  "info",
  "shadow",
] as const;
export type Semantic = (typeof SEMANTIC)[number];

export type ThemeName = "dark" | "light";

export const themes: Record<ThemeName, Record<Semantic, Primitive>> = {
  dark: {
    bg: "ink950",
    surface: "ink900",
    raised: "ink800",
    border: "ink700",
    "border-input": "ink500",
    text: "offwhite",
    "text-muted": "offwhiteMuted",
    accent: "marigold",
    "on-accent": "ink950",
    ok: "mint",
    danger: "coral",
    "on-danger": "ink950",
    info: "sky",
    shadow: "black",
  },
  light: {
    bg: "paper50",
    surface: "paper0",
    raised: "paper100",
    border: "paper300",
    "border-input": "paper500",
    text: "ink100",
    "text-muted": "slate600",
    accent: "marigoldDeep",
    "on-accent": "paper0",
    ok: "mintDeep",
    danger: "coralDeep",
    "on-danger": "paper0",
    info: "skyDeep",
    shadow: "ink100",
  },
};

/** Component tokens: named uses of semantic tokens, so a component never picks a role ad hoc. */
export const components = {
  "hud-bg": "raised",
  "hud-edge": "border-input",
  "hud-shadow": "shadow",
  "panel-bg": "surface",
  "panel-edge": "border",
  "focus-ring": "accent",
  "focus-outline": "shadow",
  "needs-you": "accent",
} as const satisfies Record<string, Semantic>;

/** Text that must stay readable on each background (WCAG AA 4.5:1); checked by `tokens.test.ts`. */
export const TEXT_PAIRS: readonly [Semantic, Semantic][] = [
  ...(["text", "text-muted", "accent", "ok", "danger", "info"] as const).flatMap((fg) =>
    (["bg", "surface", "raised"] as const).map((bg): [Semantic, Semantic] => [fg, bg]),
  ),
  ["on-accent", "accent"],
  ["on-danger", "danger"],
];

/** Interface parts that must stand out from each background (WCAG 1.4.11, 3:1). */
export const UI_PAIRS: readonly [Semantic, Semantic][] = (
  ["border-input", "accent", "ok", "danger", "info"] as const
).flatMap((fg) =>
  (["bg", "surface", "raised"] as const).map((bg): [Semantic, Semantic] => [fg, bg]),
);

/** Spacing on a 4 px grid. */
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24, 8: 32, 12: 48 } as const;

/** Small radii only: inputs and badges 2 px, panels 4 px; no pills. */
export const radius = { sm: 2, md: 4 } as const;

/** Type scale (px) and families. Hindi text and headings use the Devanagari face. */
export const type = {
  size: { xs: 12, sm: 14, md: 16, lg: 20, xl: 24, xxl: 32 },
  family: {
    display: `"Silkscreen", "Noto Sans Devanagari", ui-monospace, monospace`,
    ui: `"Geist Variable", "Noto Sans Devanagari", system-ui, sans-serif`,
    mono: `"JetBrains Mono", ui-monospace, monospace`,
    devanagari: `"Noto Sans Devanagari", "Geist Variable", system-ui, sans-serif`,
  },
} as const;

/** Motion: short, purposeful; all become 0 ms under reduced motion. */
export const motion = {
  fast: 150,
  base: 200,
  slow: 250,
  /** Things arriving: fast start, gentle stop. */
  easeEnter: "cubic-bezier(0.2, 0, 0, 1)",
  /** Things leaving: gentle start, fast end. */
  easeExit: "cubic-bezier(0.3, 0, 1, 1)",
} as const;
