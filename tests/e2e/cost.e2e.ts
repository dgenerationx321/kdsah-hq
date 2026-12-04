import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The Cost screen (p3-09-cost-settings.md part A). */

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`global-setup did not set ${name}`);
  return value;
};

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

const open = async (
  page: Page,
  prefs: { theme: "light" | "dark"; lang: "en" | "hi" } = { theme: "dark", lang: "en" },
): Promise<void> => {
  await page.addInitScript((p) => {
    localStorage.setItem("hq.theme", p.theme);
    localStorage.setItem("hq.lang", p.lang);
  }, prefs);
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}/cost#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("cost-chart")).toBeVisible();
};

test("the Cost screen shows today's spend, the chart and each breakdown", async ({ page }) => {
  const violations = await watchCsp(page);
  await open(page);
  // The demo records $2.75 and $1.45 of API spend on fake-small today.
  await expect(page.getByTestId("cost-today")).toHaveText("$4.20");
  await expect(page.getByTestId("cost-total")).toHaveText("$4.20");
  await expect(page.getByTestId("per-model")).toContainText("fake-small");
  await expect(page.getByTestId("per-agent")).toContainText("Meera");
  await expect(page.getByTestId("per-agent")).toContainText("Kabir");
  await expect(
    page.getByTestId("cost-chart").locator(".recharts-bar-rectangle").first(),
  ).toBeAttached();
  // Both tasks belong to M2.
  await expect(page.getByTestId("per-milestone")).toContainText("M2");
  await expect(page.getByTestId("per-milestone")).toContainText("$4.20");
  await expect(page.getByTestId("estimate")).toContainText("Catalogue and cart");
  expect(await violations()).toEqual([]);
});

test("the chart takes the new theme's colours when the theme changes", async ({ page }) => {
  await open(page);
  const bar = page.getByTestId("cost-chart").locator(".recharts-bar-rectangle path").first();
  const accent = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
    );
  await expect(bar).toHaveAttribute("fill", await accent());
  const dark = await accent();
  await page.getByText("Light", { exact: true }).click();
  await expect.poll(accent).not.toBe(dark);
  await expect(bar).toHaveAttribute("fill", await accent());
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Cost screen screenshot (${theme}, ${lang})`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, { theme, lang });
      await page.screenshot({ path: `${SHOTS}cost-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}
