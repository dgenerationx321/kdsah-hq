import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/**
 * Telegram in Settings (P3-12 part B, ADR 0063) against the fake Bot API: connect a bot with its token,
 * pair with the one-time code (the "user" sends it through the fake's test route), then unpair. The
 * tests run in order: each starts from what the one before it left.
 */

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
  await page.goto(
    `${env("HQ_E2E_URL")}/p/${env("HQ_E2E_SETTINGS")}/settings#t=${env("HQ_E2E_TOKEN")}`,
  );
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("telegram")).toBeVisible();
};

test.describe.configure({ mode: "serial" });

const CHAT = 777;

test("a malformed token is refused in the page; the real one connects and leaves the field", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await open(page);
  const panel = page.getByTestId("telegram");
  const token = panel.getByLabel("Bot token");
  await expect(token).toHaveAttribute("type", "password");
  await panel.screenshot({ path: `${SHOTS}telegram-connect-dark-en.png` });
  await token.fill("not-a-token");
  await panel.getByRole("button", { name: "Connect the bot" }).click();
  await expect(panel.getByText("That is not a bot token.", { exact: false })).toBeVisible();
  await expect(token).toBeFocused();
  await token.fill(env("HQ_E2E_TELEGRAM_TOKEN"));
  await panel.getByRole("button", { name: "Connect the bot" }).click();
  await expect(panel.getByRole("status")).toHaveText("Bot connected. Pair it with your chat next.");
  // Focus moves on to the next step.
  await expect(panel.getByRole("button", { name: "Pair with my chat" })).toBeFocused();
  // The token is gone from the page.
  expect(await page.content()).not.toContain(env("HQ_E2E_TELEGRAM_TOKEN"));
  expect(await violations()).toEqual([]);
});

test("pairing shows a one-time code; sent from the chat, the panel says it is paired", async ({
  page,
}) => {
  await open(page, { theme: "light", lang: "en" });
  const panel = page.getByTestId("telegram");
  await panel.getByRole("button", { name: "Pair with my chat" }).click();
  const code = panel.getByTestId("telegram-code");
  await expect(code).toHaveText(/^[A-Z2-9]{6}$/u);
  await expect(code).toBeFocused();
  await expect(panel.getByRole("status")).toContainText("Pairing code");
  await expect(panel.getByText("Send this code to @hq_test_bot", { exact: false })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Open the chat in Telegram" })).toHaveAttribute(
    "href",
    new RegExp(`^https://t\\.me/hq_test_bot\\?start=${(await code.textContent()) ?? ""}$`, "u"),
  );
  await panel.screenshot({ path: `${SHOTS}telegram-pairing-light-en.png` });
  // The poller first skips what was waiting; give it a moment, then the user sends the code.
  await page.waitForTimeout(1_500);
  const res = await fetch(`${env("HQ_E2E_TELEGRAM")}/test/write`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chatId: CHAT, text: `/start ${(await code.textContent()) ?? ""}` }),
  });
  expect(res.ok).toBe(true);
  await expect(panel.getByText("Paired with @hq_test_bot.", { exact: false })).toBeVisible({
    timeout: 10_000,
  });
  await expect(panel.getByRole("status")).toHaveText("Paired. HQ will message this chat.");
  await expect(panel.getByRole("button", { name: "Unpair" })).toBeFocused();
});

test("paired in Hindi, then unpaired", async ({ page }) => {
  await open(page, { theme: "dark", lang: "hi" });
  const panel = page.getByTestId("telegram");
  await expect(panel.getByText("@hq_test_bot से जुड़ा है", { exact: false })).toBeVisible();
  await panel.screenshot({ path: `${SHOTS}telegram-paired-dark-hi.png` });
  await panel.getByRole("button", { name: "जोड़ हटाएँ" }).click();
  await expect(panel.getByRole("button", { name: "मेरी चैट से जोड़ें" })).toBeFocused();
});
