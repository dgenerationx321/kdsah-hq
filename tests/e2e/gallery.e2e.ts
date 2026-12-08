import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The design system in the served build (docs/plans/p3-02-design-system.md part B). */

const base = (): string => {
  const url = process.env.HQ_E2E_URL;
  if (url === undefined) throw new Error("global-setup did not start the daemon");
  return url;
};

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

/** Opens the gallery with these saved preferences (as the app reads them before its first paint). */
const openGallery = async (
  page: import("@playwright/test").Page,
  prefs: { theme: "light" | "dark"; lang: "en" | "hi" },
): Promise<void> => {
  await page.addInitScript((p) => {
    localStorage.setItem("hq.theme", p.theme);
    localStorage.setItem("hq.lang", p.lang);
  }, prefs);
  await page.goto(`${base()}/__gallery`);
  await page.locator("main h1").waitFor();
  await page.evaluate(() => document.fonts.ready);
};

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`gallery in ${theme} / ${lang}: no CSP violation, right attributes, screenshot`, async ({
      page,
    }) => {
      const violations = await watchCsp(page);
      await openGallery(page, { theme, lang });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      // The token colours really reach the components (the primary button is marigold).
      const accent = theme === "dark" ? "rgb(242, 165, 58)" : "rgb(154, 88, 0)";
      await expect(page.locator(`main button[aria-keyshortcuts="A"]`)).toHaveCSS(
        "background-color",
        accent,
      );
      await page.screenshot({ path: `${SHOTS}gallery-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}

test("the shell loads under the CSP with its own fonts", async ({ page }) => {
  const violations = await watchCsp(page);
  await page.goto(`${base()}/`);
  await page.locator("h1").waitFor();
  await page.evaluate(() => document.fonts.ready);
  const fonts = await page.evaluate(() =>
    [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family),
  );
  expect(fonts.join(" ")).toMatch(/Silkscreen/u);
  expect(await violations()).toEqual([]);
});

test("the dialog opens, locks the page scroll and traps focus, with no CSP violation", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await openGallery(page, { theme: "dark", lang: "en" });
  await page.getByRole("button", { name: "Try emergency stop" }).click();
  const dialog = page.getByRole("dialog", { name: "Stop every agent now?" });
  await expect(dialog).toBeVisible();
  // Radix's scroll lock: its style element is allowed by the page's nonce.
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).overflow))
    .toBe("hidden");
  await page.screenshot({ path: `${SHOTS}dialog-dark-en.png` });
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("Tab");
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await violations()).toEqual([]);
});

test("keyboard focus is visible on the theme control", async ({ page }) => {
  await openGallery(page, { theme: "dark", lang: "en" });
  // Tab into the theme radio group: the checked radio ("Dark") takes focus.
  const theme = page.getByRole("group", { name: "Theme" });
  const focused = theme.locator("label:has(input:focus-visible)");
  for (let i = 0; i < 10 && (await focused.count()) === 0; i += 1) await page.keyboard.press("Tab");
  await expect(focused).toHaveText("Dark");
  const ring = await focused.evaluate((el) => {
    const style = getComputedStyle(el);
    return { width: style.outlineWidth, offset: style.outlineOffset, style: style.outlineStyle };
  });
  expect(ring).toEqual({ width: "2px", offset: "2px", style: "solid" });
  await page.screenshot({
    path: `${SHOTS}focus-theme-control.png`,
    clip: { x: 0, y: 0, width: 1280, height: 260 },
  });
});

test("reduced motion stills every transition", async ({ page }) => {
  const sendBack = page.getByRole("button", { name: "Send back" });
  const durations = () =>
    sendBack.evaluate((el) => getComputedStyle(el).transitionDuration.split(",").map(parseFloat));
  // Baseline: the button does animate when motion is allowed.
  await openGallery(page, { theme: "dark", lang: "en" });
  expect(Math.max(...(await durations()))).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(Math.max(...(await durations()))).toBe(0);
});

test("the redesign's office art: every role in every pose, desks in every state (p4-redesign R1)", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await openGallery(page, { theme: "dark", lang: "en" });
  const people = page.getByTestId("gallery-people");
  await expect(people.getByRole("listitem")).toHaveCount(8);
  await expect(people.getByRole("listitem", { name: "Deepak, lead" })).toBeVisible();
  // 17 poses for each of the 8 sample agents, each drawn (a canvas with pixels).
  await expect(people.locator("canvas")).toHaveCount(8 * 17);
  const drawn = await people
    .locator("canvas")
    .first()
    .evaluate((c) => {
      const ctx = (c as HTMLCanvasElement).getContext("2d");
      const d = ctx?.getImageData(
        0,
        0,
        (c as HTMLCanvasElement).width,
        (c as HTMLCanvasElement).height,
      ).data;
      let n = 0;
      if (d !== undefined) for (let i = 3; i < d.length; i += 4) if ((d[i] ?? 0) > 0) n += 1;
      return n;
    });
  expect(drawn).toBeGreaterThan(1000);
  await expect(page.getByTestId("gallery-desks").locator("canvas")).toHaveCount(5);
  await expect(page.getByTestId("gallery-furniture").locator("canvas")).toHaveCount(8 * 2 + 3);
  await page.getByTestId("gallery-people").scrollIntoViewIfNeeded();
  await page.getByTestId("gallery-people").screenshot({ path: `${SHOTS}office-people-dark.png` });
  await page.getByTestId("gallery-desks").screenshot({ path: `${SHOTS}office-desks-dark.png` });
  await page
    .getByTestId("gallery-furniture")
    .screenshot({ path: `${SHOTS}office-furniture-dark.png` });
  expect(await violations()).toEqual([]);
});
