import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The PRs and gates screen (p3-08-prs-timeline.md part A). */

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`global-setup did not set ${name}`);
  return value;
};

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

const open = async (
  page: Page,
  projectId: string,
  prefs: { theme: "light" | "dark"; lang: "en" | "hi" } = { theme: "dark", lang: "en" },
): Promise<void> => {
  await page.addInitScript((p) => {
    localStorage.setItem("hq.theme", p.theme);
    localStorage.setItem("hq.lang", p.lang);
  }, prefs);
  await page.goto(`${env("HQ_E2E_URL")}/p/${projectId}/prs#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("prs")).toBeVisible();
};

test("a PR opens to its gate runs with findings, and points to its Inbox item", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await open(page, env("HQ_E2E_INBOX"));
  const prs = page.getByTestId("pr");
  const six = prs.filter({ hasText: "Cart API with stock checks" });
  await six.getByRole("button").first().click();
  const details = six.getByTestId("pr-details");
  await expect(details.getByTestId("gates")).toContainText("Security");
  await expect(details.getByTestId("gates")).toContainText("round 3");
  await expect(details.getByTestId("gates")).toContainText("trusts the price the client sends");
  await page.screenshot({ path: `${SHOTS}prs-dark-en.png`, fullPage: true });
  // Filters by state.
  await page.getByText("Merged", { exact: true }).click();
  await expect(prs.filter({ hasText: "Cart API with stock checks" })).toHaveCount(0);
  expect(await violations()).toEqual([]);
});

test("reverting a done task asks first, and says plainly when HQ cannot", async ({ page }) => {
  await open(page, env("HQ_E2E_DEMO"));
  const merged = page.getByTestId("pr").filter({ hasText: "App shell with routing" });
  await merged.getByRole("button").first().click();
  await merged.getByRole("button", { name: "Revert this task" }).click();
  const confirm = page.getByRole("dialog", { name: "Revert M1-T01 (App shell with routing)?" });
  await expect(confirm).toContainText("waits until you merge the revert");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Open the revert" }).click();
  // The e2e daemon runs no agents or git host: HQ refuses, and the dialog says why.
  await expect(confirm.getByRole("alert")).toContainText("not run by this daemon");
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`PRs screen screenshot (${theme}, ${lang})`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, env("HQ_E2E_INBOX"), { theme, lang });
      await page.getByTestId("pr").first().getByRole("button").first().click();
      await page.screenshot({ path: `${SHOTS}prs-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}
