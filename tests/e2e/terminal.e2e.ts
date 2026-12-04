import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The live terminal (p3-07-team.md part B): xterm.js under the CSP, read-only, in the drawer. */

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`global-setup did not set ${name}`);
  return value;
};

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

for (const theme of ["dark", "light"] as const) {
  test(`xterm.js renders a terminal's history with no CSP violation (${theme})`, async ({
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
    await expect(terminal.locator(".xterm-rows")).toContainText("cart/total.test.ts");
    await expect(terminal.locator(".xterm-rows")).toContainText("Tests  1 failed | 4 passed");
    // Read-only: nothing typed reaches it (xterm's input is disabled).
    await expect(terminal).toHaveAttribute("role", "log");
    await terminal.screenshot({ path: `${SHOTS}terminal-${theme}.png` });
    // xterm.js added its style elements with the page's nonce, so none was blocked.
    expect(await violations()).toEqual([]);
  });
}

test("the drawer says when this HQ runs no terminal for the project", async ({ page }) => {
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}/team#t=${env("HQ_E2E_TOKEN")}`);
  await page.getByTestId("team-agent").filter({ hasText: "Meera" }).click();
  const drawer = page.getByRole("dialog", { name: "Meera" });
  await expect(drawer.getByRole("region", { name: "Terminal" })).toContainText(
    "not run by this HQ",
  );
});
