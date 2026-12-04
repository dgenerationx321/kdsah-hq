import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The Team screen, accounts and the agent drawer (p3-07-team.md part A). */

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
  await page.goto(`${env("HQ_E2E_URL")}/p/${projectId}/team#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("team")).toBeVisible();
};

test("agents by role; a row opens the drawer with the task, its handoff, messages and cost", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await open(page, env("HQ_E2E_DEMO"));
  await expect(page.getByTestId("team").getByRole("region", { name: "lead" })).toContainText(
    "Asha",
  );
  await page.getByTestId("team-agent").filter({ hasText: "Meera" }).click();
  const drawer = page.getByRole("dialog", { name: "Meera" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId("drawer-task")).toContainText("Product grid with filters");
  await expect(drawer.getByTestId("handoff")).toContainText("filters are next");
  await expect(drawer.getByTestId("handoff")).toContainText("Toggle the in-stock filter");
  await expect(drawer.getByTestId("drawer-messages")).toContainText(
    "Keep the filter state in the URL",
  );
  await expect(drawer.getByTestId("drawer-cost")).toContainText("$2.75");
  await page.screenshot({ path: `${SHOTS}drawer-dark-en.png`, fullPage: true });
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  // Focus returns to the row that opened it.
  await expect(page.getByTestId("team-agent").filter({ hasText: "Meera" })).toBeFocused();
  expect(await violations()).toEqual([]);
});

test("stopping asks first; the lead cannot be stopped", async ({ page }) => {
  await open(page, env("HQ_E2E_DEMO"));
  await page.getByTestId("team-agent").filter({ hasText: "Asha" }).click();
  const lead = page.getByRole("dialog", { name: "Asha" });
  await expect(lead).toContainText("Pause the project instead");
  await expect(lead.getByRole("button", { name: "Stop this agent" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("team-agent").filter({ hasText: "Ravi" }).click();
  await page.getByRole("button", { name: "Stop this agent" }).click();
  const confirm = page.getByRole("dialog", { name: "Stop Ravi?" });
  await expect(confirm).toContainText("leaves the team for good");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  // Confirmed: this e2e daemon runs no agents, so HQ refuses plainly and the dialog says why.
  await page.getByRole("button", { name: "Stop this agent" }).click();
  await page.getByRole("button", { name: "Stop the agent" }).click();
  await expect(page.getByRole("dialog", { name: "Stop Ravi?" }).getByRole("alert")).toContainText(
    "not run by this daemon",
  );
});

test("an account is connected; its key never shows again", async ({ page }) => {
  await open(page, env("HQ_E2E_DEMO"));
  const key = "sk-test-e2e-0123456789abcdef";
  await page.getByLabel("Provider").selectOption("openai");
  await page.getByLabel("How it signs in").selectOption("api_key");
  await page.getByLabel("Name", { exact: true }).fill("E2E OpenAI");
  await page.getByLabel("API key").fill(key);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Account connected." })).toBeVisible();
  await expect(page.getByTestId("accounts")).toContainText("E2E OpenAI");
  await expect(page.getByTestId("accounts")).toContainText("Key stored in your keychain");
  await expect(page.getByLabel("API key")).toHaveValue("");
  const stored = await page.evaluate(() => {
    const all = (store: Storage): string[] =>
      Object.keys(store).map((k) => `${k}=${store.getItem(k) ?? ""}`);
    return [...all(localStorage), ...all(sessionStorage)].join(" ");
  });
  expect(stored).not.toContain(key);
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Team screen screenshot (${theme}, ${lang})`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, env("HQ_E2E_DEMO"), { theme, lang });
      await page.screenshot({ path: `${SHOTS}team-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}
