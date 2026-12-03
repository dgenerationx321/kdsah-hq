import {
  components,
  motion,
  primitives,
  radius,
  SEMANTIC,
  space,
  themes,
  type,
  type ThemeName,
} from "./tokens.js";

/**
 * The stylesheet generated from `tokens.ts` (committed as `tokens.css`; a test keeps them in step). It
 * holds custom properties only — the theme is picked by `data-theme` on `<html>` ("light", "dark", or
 * none for the system setting), reduced motion by `data-motion` or the system setting — and the Tailwind
 * `@theme` mapping, so utility classes follow the theme.
 */
export const tokensCss = (): string => {
  const themeVars = (name: ThemeName): string =>
    SEMANTIC.map((role) => `  --${role}: ${primitives[themes[name][role]]};`).join("\n");
  const componentVars = Object.entries(components)
    .map(([name, role]) => `  --${name}: var(--${role});`)
    .join("\n");
  const scale = [
    ...Object.entries(space).map(([k, v]) => `  --space-${k}: ${String(v)}px;`),
    `  --dur-fast: ${String(motion.fast)}ms;`,
    `  --dur-base: ${String(motion.base)}ms;`,
    `  --dur-slow: ${String(motion.slow)}ms;`,
    `  --ease-enter: ${motion.easeEnter};`,
    `  --ease-exit: ${motion.easeExit};`,
  ].join("\n");
  const still = ["  --dur-fast: 0ms;", "  --dur-base: 0ms;", "  --dur-slow: 0ms;"].join("\n");
  // Colours follow the theme, so utilities read them through the semantic variables. Tailwind's own
  // palette is switched off first (in the same block, before ours), so bg-purple-500 produces nothing.
  const tailwindColours = [
    "  --color-*: initial;",
    ...SEMANTIC.map((role) => `  --color-${role}: var(--${role});`),
    ...Object.keys(components).map((name) => `  --color-${name}: var(--${name});`),
  ].join("\n");
  // Families, radii and the type scale never change with the theme: Tailwind emits them itself.
  const tailwindFixed = [
    ...Object.entries(type.family).map(([k, v]) => `  --font-${k}: ${v};`),
    ...Object.entries(radius).map(([k, v]) => `  --radius-${k}: ${String(v)}px;`),
    // The type scale with its line heights: 1.5 for text, 1.2 from 20 px up.
    ...Object.entries(type.size).flatMap(([k, v]) => [
      `  --text-${k}: ${String(v)}px;`,
      `  --text-${k}--line-height: ${v >= 20 ? "1.2" : "1.5"};`,
    ]),
  ].join("\n");
  return `/* Generated from src/design/tokens.ts by src/design/css.ts. Do not edit; it is rewritten by every UI build (pnpm build). */

:root {
${scale}
${componentVars}
  color-scheme: dark;
${themeVars("dark")}
}

:root[data-theme="light"] {
  color-scheme: light;
${themeVars("light")}
}

@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) {
    color-scheme: light;
${themeVars("light").replaceAll("\n  ", "\n    ").replace(/^ {2}/u, "    ")}
  }
}

:root[data-motion="reduced"] {
${still}
}

@media (prefers-reduced-motion: reduce) {
  :root:not([data-motion="full"]) {
${still.replaceAll("  --", "    --")}
  }
}

@theme inline {
${tailwindColours}
}

@theme static {
${tailwindFixed}
}
`;
};
