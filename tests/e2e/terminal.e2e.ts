import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The live terminal (p3-07-team.md part B, ADR 0053): xterm.js under the CSP, read-only, 200 wide. */

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`global-setup did not set ${name}`);
  return value;
};

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

for (const theme of ["dark", "light"] as const) {
  test(`xterm.js renders truecolour and wide output with no CSP violation (${theme})`, async ({
    page,
  }) => {
    const violations = await watchCsp(page);
    await page.addInitScript((th) => {
      localStorage.setItem("hq.theme", th);
      localStorage.setItem("hq.lang", "en");
    }, theme);
    await page.goto(`${env("HQ_E2E_URL")}/__gallery#t=${env("HQ_E2E_TOKEN")}`);
    const terminal = page.getByTestId("terminal");
    await terminal.scrollIntoViewIfNeeded();
    // The last lines are readable as text (for screen readers), whichever renderer draws them.
    const region = page.getByRole("region", { name: "Terminal" });
    await expect(region.locator("pre")).toContainText("cart/total.test.ts", { timeout: 10_000 });
    await expect(region.locator("pre")).toContainText("truecolour marigold");
    // 200 columns: the wide line stays on one row (the box scrolls instead of reflowing).
    await expect(region.locator("pre")).toContainText(`${"wide line ".repeat(17)}end`);
    await terminal.screenshot({ path: `${SHOTS}terminal-${theme}.png` });
    // Truecolour and xterm's own style elements passed the CSP.
    expect(await violations()).toEqual([]);
  });
}

test("keys never stop at the terminal: Tab moves on", async ({ page }) => {
  await page.goto(`${env("HQ_E2E_URL")}/__gallery#t=${env("HQ_E2E_TOKEN")}`);
  const terminal = page.getByTestId("terminal");
  await terminal.scrollIntoViewIfNeeded();
  await expect(page.getByRole("region", { name: "Terminal" }).locator("pre")).toContainText(
    "cart/total.test.ts",
    { timeout: 10_000 },
  );
  await terminal.click();
  await page.keyboard.press("Tab");
  const focused = await page.evaluate(() => document.activeElement?.className ?? "");
  expect(focused).not.toContain("xterm-helper-textarea");
});

test("the drawer says when this HQ runs no terminal for the project", async ({ page }) => {
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}/team#t=${env("HQ_E2E_TOKEN")}`);
  await page.getByTestId("team-agent").filter({ hasText: "Meera" }).click();
  const drawer = page.getByRole("dialog", { name: "Meera" });
  await expect(drawer.getByRole("region", { name: "Terminal" })).toContainText(
    "not run by this HQ",
  );
});
