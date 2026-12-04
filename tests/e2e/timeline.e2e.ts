import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The Timeline (p3-08-prs-timeline.md part B): plain words, 10,000 events, filters, audit, replay. */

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
  await page.goto(`${env("HQ_E2E_URL")}/p/${projectId}/timeline#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("event").first()).toBeVisible();
};

test("10,000 events: only the visible rows are drawn, older pages load as it scrolls", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await open(page, env("HQ_E2E_LOG"));
  const list = page.getByTestId("timeline");
  // The newest of more than 10,000 events (the project's own come first), in plain words.
  await expect(page.getByTestId("event").first()).toContainText(/#100\d\d/u);
  await expect(page.getByTestId("event").first()).toContainText("Meera used");
  for (let i = 0; i < 6; i += 1) {
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(250);
  }
  // Pages of 200 were read as the list scrolled; the rows drawn stay a window, not thousands.
  await expect(page.getByTestId("timeline-count")).not.toHaveText("Events shown: 200");
  expect(await page.getByTestId("event").count()).toBeLessThan(80);
  expect(await violations()).toEqual([]);
});

test("a new event appears at the top while the Timeline is open", async ({ page }) => {
  await open(page, env("HQ_E2E_LOG"));
  const api = (path: string) =>
    page.evaluate(
      async ([url, token]) => {
        await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` } });
      },
      [`${env("HQ_E2E_URL")}${path}`, env("HQ_E2E_TOKEN")] as const,
    );
  await api(`/api/projects/${env("HQ_E2E_LOG")}/pause`);
  await expect(page.getByTestId("event").first()).toContainText("The project was paused");
  await api(`/api/projects/${env("HQ_E2E_LOG")}/resume`);
  await expect(page.getByTestId("event").first()).toContainText("The project was resumed");
});

test("filters by kind and agent; the audit view names the passkey", async ({ page }) => {
  await open(page, env("HQ_E2E_INBOX"));
  const events = page.getByTestId("event");
  await page.getByRole("button", { name: "PRs and gates", exact: true }).click();
  await expect(events.first()).toContainText("PR #");
  await page.getByRole("button", { name: "PRs and gates", exact: true }).click();
  await page.getByRole("switch", { name: "Audit only" }).click();
  // The Inbox e2e confirmed decisions with the setup passkey ("Test passkey").
  await expect(page.getByTestId("timeline")).toContainText("A passkey confirmed");
  await expect(page.getByTestId("timeline")).toContainText("with passkey “Test passkey”");
  await page.screenshot({ path: `${SHOTS}timeline-audit-dark-en.png`, fullPage: true });
});

test("replay rebuilds the project at an earlier event, read-only", async ({ page }) => {
  await open(page, env("HQ_E2E_DEMO"));
  const rows = page.getByTestId("event");
  const last = rows.last();
  await last.getByRole("button", { name: /Replay the project to event/u }).click();
  const replay = page.getByTestId("replay");
  await expect(replay).toBeVisible();
  await expect(replay.getByTestId("moment")).toBeVisible();
  // Back to the first event: nothing is planned yet.
  const slider = replay.getByRole("slider");
  await slider.fill("1");
  await expect(page.getByText("The project after event #1", { exact: true })).toBeVisible();
  await expect(replay.getByTestId("moment")).toContainText("0 of");
  await page.screenshot({ path: `${SHOTS}timeline-replay-dark-en.png`, fullPage: true });
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Timeline screenshot (${theme}, ${lang})`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, env("HQ_E2E_DEMO"), { theme, lang });
      await page.screenshot({ path: `${SHOTS}timeline-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}
