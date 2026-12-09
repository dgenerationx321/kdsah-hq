import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";
import { usePasskey } from "./passkey.js";

/**
 * The Settings screen (p3-09-cost-settings.md part B). The tests run in order on one project, whose
 * committed project.json changed after HQ seeded its settings from it.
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
  await expect(page.getByTestId("project-settings")).toBeVisible();
};

// Each test starts from what the one before it left.
test.describe.configure({ mode: "serial" });

const parallel = (page: Page) => page.getByLabel("Agents working at once");

test("the committed files differ; using them takes their values", async ({ page }) => {
  const violations = await watchCsp(page);
  await open(page);
  const banner = page.getByTestId("file-differs");
  await expect(banner).toBeVisible();
  await expect(parallel(page)).toHaveValue("3");
  await page.screenshot({ path: `${SHOTS}settings-files-dark-en.png`, fullPage: true });
  // 3 → 2 agents only narrows: no passkey.
  await banner.getByRole("button", { name: "Use the files' values" }).click();
  await expect(banner).toBeHidden();
  await expect(parallel(page)).toHaveValue("2");
  expect(await violations()).toEqual([]);
});

test("a narrowing change saves at once; a bad value says what to fix", async ({ page }) => {
  await open(page);
  await parallel(page).fill("1");
  await expect(page.getByTestId("widening")).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(parallel(page)).toHaveValue("1");
  const domains = page.getByLabel("This project's allowed websites");
  await domains.fill("https://docs.example.com/path");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Write bare domains like docs.example.com")).toBeVisible();
  await expect(domains).toHaveAttribute("aria-invalid", "true");
});

test("a widening change says why, and the passkey confirms it", async ({ page }) => {
  const passkey = await usePasskey(page);
  await open(page);
  const before = await passkey.signCount();
  await parallel(page).fill("3");
  await page.getByLabel("This project's allowed websites").fill("api.example.com");
  const widening = page.getByTestId("widening");
  await expect(widening).toContainText("more agents may work at once");
  await expect(widening).toContainText("new allowed websites: api.example.com");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(parallel(page)).toHaveValue("3");
  expect(await passkey.signCount()).toBeGreaterThan(before);
});

test("how often the passkey is asked: a change is itself confirmed, never warns (ADR 0082)", async ({
  page,
}) => {
  const passkey = await usePasskey(page);
  await open(page);
  const form = page.getByTestId("passkey-window");
  await expect(form.getByRole("radio", { name: "Every time" })).toBeChecked();
  const save = form.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await form.getByText("Never", { exact: true }).click();
  await expect(form.getByRole("note")).toContainText("merges included");
  await form.getByText("15 minutes", { exact: true }).click();
  await expect(form.getByRole("note")).toHaveCount(0);
  const before = await passkey.signCount();
  await save.click();
  await expect.poll(() => passkey.signCount()).toBeGreaterThan(before);
  await expect(form.getByRole("radio", { name: "15 minutes" })).toBeChecked();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(form.getByRole("radio", { name: "15 minutes" })).toBeChecked();
  // Back to the default, so the next tests are asked for the passkey as before.
  await form.getByText("Every time", { exact: true }).click();
  const again = await passkey.signCount();
  await save.click();
  await expect.poll(() => passkey.signCount()).toBeGreaterThan(again);
  await page.reload();
  await expect(form.getByRole("radio", { name: "Every time" })).toBeChecked();
});

test("this computer: where agents run, and notifications with quiet hours", async ({ page }) => {
  await open(page);
  const sandbox = page.getByTestId("sandbox-mode");
  await expect(sandbox).toContainText("HQ hires no agent until you choose");
  // Choosing is not saving: the change waits for its own button.
  await sandbox.getByText("Lite", { exact: true }).click();
  await expect(sandbox).toContainText("best effort");
  await page.keyboard.press("ArrowLeft");
  await expect(sandbox.getByRole("radio", { name: "Sandbox (sbx)" })).toBeChecked();
  await expect(page.getByText("Agents hired from now on run here")).toHaveCount(0);
  await sandbox.getByText("Lite", { exact: true }).click();
  await sandbox.getByRole("button", { name: "Run new agents in Lite" }).click();
  await expect(page.getByText("Agents hired from now on run here")).toBeVisible();
  await expect(sandbox.getByRole("button")).toHaveCount(0);
  await expect(sandbox).toContainText("best effort");
  const notify = page.getByTestId("notifications");
  await notify.getByRole("switch", { name: "A milestone is done" }).click();
  await notify.getByRole("switch", { name: "Quiet hours" }).click();
  await notify.getByLabel("From", { exact: true }).fill("07:00");
  await notify.getByLabel("To", { exact: true }).fill("07:00");
  await notify.getByRole("button", { name: "Save notifications" }).click();
  await expect(notify.getByText("must start and end at different times")).toBeVisible();
  await notify.getByLabel("From", { exact: true }).fill("22:30");
  await notify.getByRole("button", { name: "Save notifications" }).click();
  await expect(page.getByText("Notifications saved.")).toBeVisible();
  // Read back from the daemon.
  await page.reload();
  await expect(page.getByTestId("notifications").getByLabel("From", { exact: true })).toHaveValue(
    "22:30",
  );
  await expect(
    page.getByTestId("notifications").getByRole("switch", { name: "A milestone is done" }),
  ).toHaveAttribute("aria-checked", "false");
});

test("a change made elsewhere never replaces unsaved edits", async ({ page }) => {
  await open(page);
  await page.getByLabel("Largest team it may approve").fill("5");
  // Another tab narrows the settings meanwhile.
  const url = `${env("HQ_E2E_URL")}/api/projects/${env("HQ_E2E_SETTINGS")}/settings`;
  const headers = { authorization: `Bearer ${env("HQ_E2E_TOKEN")}` };
  const now = (await (await page.request.get(url, { headers })).json()) as {
    settings: { limits: Record<string, unknown> };
  };
  const res = await page.request.put(url, {
    headers,
    data: { settings: { ...now.settings, limits: { ...now.settings.limits, maxGateRounds: 2 } } },
  });
  expect(res.status()).toBe(200);
  const notice = page.getByTestId("changed-elsewhere");
  await expect(notice).toBeVisible();
  await expect(page.getByLabel("Largest team it may approve")).toHaveValue("5");
  await notice.getByRole("button", { name: "Load the new settings" }).click();
  await expect(page.getByLabel("Gate rounds before you are asked")).toHaveValue("2");
  await expect(page.getByLabel("Largest team it may approve")).toHaveValue("");
});

test("network: each agent's list with its layers; a blocked site asked for on its behalf", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await open(page);
  const net = page.getByTestId("network");
  const kabir = net.getByTestId("allowlist").filter({ hasText: "Kabir" });
  await kabir.locator("summary").click();
  await expect(kabir).toContainText("docs.stripe.com");
  await expect(kabir).toContainText("your grant");
  await expect(net.getByTestId("grants")).toContainText("docs.stripe.com");
  const blocked = net.getByTestId("blocked");
  await expect(blocked).toHaveCount(3);
  await expect(blocked.filter({ hasText: "10.0.0.8" })).toContainText("Not a website name");
  const paste = blocked.filter({ hasText: "pastebin.com" });
  await expect(paste).toContainText("can send data out");
  const uploads = blocked.filter({ hasText: "uploads.example.net" });
  await uploads.getByRole("button", { name: "Ask for it on Kabir's behalf" }).click();
  await expect(uploads.getByRole("link", { name: "Waiting in your Inbox" })).toBeVisible();
  await paste.getByRole("button", { name: "Ask for it on Kabir's behalf" }).click();
  await expect(paste.getByRole("link", { name: "Waiting in your Inbox" })).toBeVisible();
  await expect(net.getByTestId("requests")).toContainText("uploads.example.net");
  await page.screenshot({ path: `${SHOTS}settings-network-dark-en.png`, fullPage: true });
  // The Inbox item it opened, with the passkey decision like any request.
  // The Inbox items it opened (they stay open: the screenshot tests after this one show them).
  await uploads.getByRole("link", { name: "Waiting in your Inbox" }).click();
  await expect(page.getByText("Kabir asks for domain uploads.example.net").first()).toBeVisible();
  // The paste site is flagged on its card before anyone approves it.
  await page.getByText("Kabir asks for domain pastebin.com").first().click();
  await expect(page.getByTestId("exfil-warning").first()).toContainText("send data out");
  expect(await violations()).toEqual([]);
});

test("switching languages quickly ends in the last one chosen, and it is the one saved", async ({
  page,
}) => {
  await open(page);
  // The group is named in the page's language: it may already read "भाषा" when the second click comes
  // (a slow machine loads the Hindi strings first).
  const bar = page.getByRole("group", { name: /^(Language|भाषा)$/u });
  await bar.getByText("हिन्दी").click();
  await bar.getByText("English").click();
  await expect(page.getByRole("heading", { name: "This project" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole("heading", { name: "This project" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("hq.lang"))).toBe("en");
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Settings screenshot (${theme}, ${lang})`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, { theme, lang });
      await page.screenshot({ path: `${SHOTS}settings-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}
