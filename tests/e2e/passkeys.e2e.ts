import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";
import { usePasskey } from "./passkey.js";

/** The Passkeys screen and the `/passkey` redirect (p3-05-inbox.md part A, ADR 0051). */

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`global-setup did not set ${name}`);
  return value;
};

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

const open = async (
  page: Page,
  path: string,
  prefs: { theme: "light" | "dark"; lang: "en" | "hi" } = { theme: "dark", lang: "en" },
): Promise<void> => {
  await page.addInitScript((p) => {
    localStorage.setItem("hq.theme", p.theme);
    localStorage.setItem("hq.lang", p.lang);
  }, prefs);
  await page.goto(`${env("HQ_E2E_URL")}${path}#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
};

test("the old passkey link lands on the Passkeys screen with its access key", async ({ page }) => {
  await open(page, "/passkey");
  await expect(page).toHaveURL(`${env("HQ_E2E_URL")}/passkeys`);
  await expect(page.getByRole("heading", { name: "Passkeys", level: 1 })).toBeVisible();
  await expect(page.getByTestId("passkeys")).toContainText("Test passkey");
});

test("adding a second passkey asks the existing one first, then creates the new one", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  const key = await usePasskey(page);
  await open(page, "/passkeys");
  // The device with the passkey cannot hold a second one for HQ: that says so plainly.
  await page.getByRole("button", { name: "Add passkey" }).click();
  await expect(page.getByRole("alert")).toContainText("already holds a passkey for HQ");
  await key.addEmptyDevice();
  const list = page.getByTestId("passkeys");
  await expect(list.getByRole("listitem").first()).toBeVisible();
  // Counted, not assumed: a retry or another test may have added passkeys before.
  const count = await list.getByRole("listitem").count();
  await expect(page.getByRole("heading", { name: "Add another passkey" })).toBeVisible();
  const before = await key.signCount();
  await page.getByLabel("Name").fill("Work laptop");
  await page.getByRole("button", { name: "Add passkey" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Passkey added." })).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(count + 1);
  await expect(list).toContainText("Work laptop");
  // The existing passkey signed the approval: it is now shown as used.
  expect(await key.signCount()).toBeGreaterThan(before);
  await expect(list.getByRole("listitem").first()).toContainText("Last used");
  expect(await violations()).toEqual([]);
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Passkeys screen screenshot (${theme}, ${lang})`, async ({ page }) => {
      await open(page, "/passkeys", { theme, lang });
      await expect(page.getByTestId("passkeys")).toBeVisible();
      await page.screenshot({ path: `${SHOTS}passkeys-${theme}-${lang}.png`, fullPage: true });
    });
  }
}

test("the Lobby links to the Passkeys screen", async ({ page }) => {
  await open(page, "/");
  await page.getByRole("link", { name: "Passkeys" }).click();
  await expect(page).toHaveURL(`${env("HQ_E2E_URL")}/passkeys`);
  await expect(page.getByRole("heading", { name: "Passkeys", level: 1 })).toBeFocused();
});
