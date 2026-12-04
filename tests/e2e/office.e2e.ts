import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The office renderer (p3-10-office-engine.md part B; §1.15, §1.16). */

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
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("office")).toHaveAttribute("data-ready", "true", {
    timeout: 20_000,
  });
};

test("the office draws the team at its desks with WebGL, under the CSP", async ({ page }) => {
  const violations = await watchCsp(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page);
  const office = page.getByTestId("office");
  await expect(office.locator("canvas")).toBeVisible();
  // The demo team (four agents) is in the office and in the screen readers' list.
  await expect(office).toHaveAttribute("data-agents", "4");
  await expect(office.getByRole("listitem")).toHaveCount(4);
  await expect(office).toHaveAttribute("aria-label", "The office: 4 agents at work");
  // The canvas really shows the room: a detailed picture, not one flat fill (a flat fill compresses to
  // almost nothing as PNG).
  const shot = await office.locator("canvas").screenshot();
  expect(shot.byteLength).toBeGreaterThan(8000);
  expect(errors).toEqual([]);
  expect(await violations()).toEqual([]);
});

test("idle, the office runs at 30 frames a second at most, and stops in a hidden tab", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  await expect(office).toHaveAttribute("data-max-fps", "30");
  await expect(office).toHaveAttribute("data-running", "true");
  await expect
    .poll(async () => Number(await office.getAttribute("data-fps")), { timeout: 5000 })
    .toBeGreaterThan(0);
  expect(Number(await office.getAttribute("data-fps"))).toBeLessThanOrEqual(32);
  // The tab goes to the background.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(office).toHaveAttribute("data-running", "false");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(office).toHaveAttribute("data-running", "true");
});

test("from the focused office canvas, Tab switches to the dashboard (ADR 0050)", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  await office.focus();
  await expect(office).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page).toHaveURL(new RegExp(`/p/${env("HQ_E2E_DEMO")}/home`, "u"));
  await expect(page.getByRole("heading", { name: "Home", level: 2 })).toBeFocused();
});

test("the office shows what needs the user, and a click on an agent opens its drawer", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  // Two Inbox items wait on two agents: a red ! over each and the dot on the user's desk; one
  // milestone done is ticked on the whiteboard (§1.15).
  await expect
    .poll(async () => JSON.parse((await office.getAttribute("data-scene")) ?? "{}") as object)
    .toMatchObject({ inboxDot: true, bubbles: 2, ticks: 1 });
  const points = JSON.parse((await office.getAttribute("data-points")) ?? "{}") as Record<
    string,
    { x: number; y: number }
  >;
  const kabir = points.kabir;
  expect(kabir).toBeDefined();
  if (kabir === undefined) return;
  await office.locator("canvas").click({ position: kabir });
  await expect(page.getByRole("dialog", { name: "Kabir" })).toBeVisible();
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Office screenshot (${theme}, ${lang})`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, { theme, lang });
      await page.screenshot({ path: `${SHOTS}office-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}
