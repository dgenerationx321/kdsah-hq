import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { tokensCss } from "./css.js";
import { primitives, SEMANTIC, TEXT_PAIRS, themes, UI_PAIRS, type ThemeName } from "./tokens.js";

/** WCAG 2.x relative luminance and contrast ratio. */
const luminance = (hex: string): number => {
  const channel = (i: number): number => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const THEMES: ThemeName[] = ["dark", "light"];
const colour = (theme: ThemeName, role: (typeof SEMANTIC)[number]): string =>
  primitives[themes[theme][role]];

describe("design tokens (docs/plans/phase-3.md §2.2)", () => {
  it.each(THEMES)("%s: every text pair reaches WCAG AA (4.5:1)", (theme) => {
    for (const [fg, bg] of TEXT_PAIRS) {
      const ratio = contrast(colour(theme, fg), colour(theme, bg));
      expect(ratio, `${theme}: ${fg} on ${bg} is ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(THEMES)("%s: every interface part stands out (3:1, WCAG 1.4.11)", (theme) => {
    for (const [fg, bg] of UI_PAIRS) {
      const ratio = contrast(colour(theme, fg), colour(theme, bg));
      expect(ratio, `${theme}: ${fg} on ${bg} is ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("gives every theme every role, and every primitive is a 6-digit hex colour", () => {
    for (const theme of THEMES)
      expect(Object.keys(themes[theme]).sort()).toEqual([...SEMANTIC].sort());
    for (const hex of Object.values(primitives)) expect(hex).toMatch(/^#[0-9A-F]{6}$/u);
  });

  it("the committed tokens.css is the one tokens.ts generates (rebuild the UI after a change)", () => {
    const committed = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
    expect(committed.replaceAll("\r\n", "\n")).toBe(tokensCss());
  });

  it("the stylesheet defines every role for both themes and stills motion when asked", () => {
    const css = tokensCss();
    for (const role of SEMANTIC)
      expect(css.split(`--${role}: `).length - 1).toBeGreaterThanOrEqual(3);
    expect(css).toContain(':root[data-motion="reduced"]');
    expect(css).toContain("prefers-reduced-motion: reduce");
    // Tailwind's palette reset comes once, before the token colours (after them it erases them).
    const reset = css.indexOf("--color-*: initial;");
    expect(reset).toBeGreaterThan(-1);
    expect(reset).toBeLessThan(css.indexOf("--color-accent: var(--accent);"));
    expect(css.split("--color-*: initial;")).toHaveLength(2);
    expect(css).not.toMatch(/--(font|radius)-[a-z]+: var\(--\1/u);
  });
});
