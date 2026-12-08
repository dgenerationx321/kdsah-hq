import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The Lobby, the project shell, the HUD and Home (docs/plans/p3-04-shell.md part A). */

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`global-setup did not set ${name}`);
  return value;
};

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

/** Opens `path` with the token and these saved preferences; waits for fonts. */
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

const demoRow = (page: Page) =>
  page
    .getByTestId("lobby-row")
    .filter({ has: page.getByRole("link", { name: "e2e-studio", exact: true }) });

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Lobby and Home in ${theme} / ${lang}: live figures, no CSP violation, screenshots`, async ({
      page,
    }) => {
      const violations = await watchCsp(page);
      await open(page, "/", { theme, lang });
      await expect(page.getByTestId("lobby-row")).toHaveCount(7);
      // The demo project's figures come from its live stream (the same rule as the daemon's list).
      await expect(demoRow(page).getByTestId("lobby-working")).toContainText("2");
      await expect(demoRow(page).getByTestId("lobby-working")).toContainText("4");
      // The demo project's own count (the total also holds the Inbox project, which other tests decide).
      await expect(demoRow(page).getByTestId("run-state")).toContainText("2");
      await expect(page.getByTestId("lobby-needs-you")).toBeVisible();
      await page.screenshot({ path: `${SHOTS}lobby-${theme}-${lang}.png`, fullPage: true });

      await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}/home`);
      await expect(page.getByTestId("connection")).toBeVisible();
      await expect(page.getByTestId("hud-agents")).toContainText("2");
      await expect(page.getByTestId("hud-needs-you")).toContainText("2");
      await expect(page.getByTestId("hud-cost")).toContainText("4.20");
      await expect(page.getByText("Product grid with filters")).toBeVisible();
      await expect(
        page.getByText("Should out-of-stock products stay visible in the grid?"),
      ).toBeVisible();
      await expect(page.getByText("[M1-T02] Health route and database setup")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `${SHOTS}home-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}

test("waiting items draw the eye: the Needs you counter and the Inbox badge pulse until the Inbox is opened (ADR 0074)", async ({
  page,
}) => {
  // Watched from before the page loads: the pulse starts when the figures arrive, maybe before fonts.
  const hudOn = page.waitForSelector('[data-testid="hud-needs-you"][data-attention="on"]', {
    timeout: 20_000,
  });
  const badgeOn = page.waitForSelector('[data-testid="nav-inbox-count"][data-attention="on"]', {
    timeout: 20_000,
  });
  await open(page, `/p/${env("HQ_E2E_DEMO")}/home`);
  await Promise.all([hudOn, badgeOn]);
  const hud = page.getByTestId("hud-needs-you");
  const badge = page.getByTestId("nav-inbox-count");
  await expect(hud).toContainText("2");
  // It keeps pulsing while the items are unseen, past the old 3 s, and on another screen too.
  await page.waitForTimeout(5_000);
  await expect(hud).toHaveAttribute("data-attention", "on");
  const nav = page.getByRole("navigation", { name: "Screens" });
  await nav.getByRole("link", { name: "Plan" }).click();
  await expect(page).toHaveURL(/\/plan$/u);
  await expect(page.getByTestId("hud-needs-you")).toHaveAttribute("data-attention", "on");
  await expect(badge).toHaveAttribute("data-attention", "on");
  // Opening the Inbox shows them: both stop (WCAG 2.2.2), and stay still on the way back.
  await nav.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox$/u);
  await expect(page.getByTestId("hud-needs-you")).not.toHaveAttribute("data-attention", "on");
  await expect(badge).not.toHaveAttribute("data-attention", "on");
  await nav.getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(/\/home$/u);
  await page.waitForTimeout(500);
  await expect(page.getByTestId("hud-needs-you")).not.toHaveAttribute("data-attention", "on");
  await expect(badge).toBeVisible();
});

test("under reduced motion the counters never pulse", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("hq.motion", "reduced");
  });
  await open(page, `/p/${env("HQ_E2E_DEMO")}/home`);
  const hud = page.getByTestId("hud-needs-you");
  await expect(hud).toContainText("2");
  await page.waitForTimeout(500);
  await expect(hud).not.toHaveAttribute("data-attention", "on");
  await expect(page.getByTestId("nav-inbox-count")).not.toHaveAttribute("data-attention", "on");
});

test("every screen is one click away and marked as the current one", async ({ page }) => {
  await open(page, `/p/${env("HQ_E2E_DEMO")}`);
  const nav = page.getByRole("navigation", { name: "Screens" });
  // The office is the main screen.
  await expect(nav.getByRole("link", { name: "Office" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("office")).toBeVisible();
  const screens: [string, string][] = [
    ["Home", "/home"],
    ["Inbox", "/inbox"],
    ["PRD", "/prd"],
    ["Plan", "/plan"],
    ["Team", "/team"],
    ["PRs and gates", "/prs"],
    ["Timeline", "/timeline"],
    ["Cost", "/cost"],
    ["Settings", "/settings"],
    ["Office", ""],
  ];
  for (const [name, suffix] of screens) {
    await nav.getByRole("link", { name, exact: false }).first().click();
    await expect(page).toHaveURL(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}${suffix}`);
    await expect(nav.getByRole("link", { name, exact: false }).first()).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
  // Back returns to the previous screen.
  await page.goBack();
  await expect(page).toHaveURL(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}/settings`);
  // The Needs you counter leads to the Inbox; the Lobby link leads home.
  await page.getByTestId("hud-needs-you").click();
  await expect(page).toHaveURL(/\/inbox$/u);
  await page.getByRole("link", { name: "Lobby" }).click();
  await expect(page.getByTestId("lobby-row")).toHaveCount(7);
  // Each page names itself in the tab, and focus moves to the new page's heading (the link is gone).
  await expect(page).toHaveTitle("Lobby · KDSah HQ");
  await page.getByRole("link", { name: "e2e-studio", exact: true }).click();
  await expect(page).toHaveTitle("Office · e2e-studio · KDSah HQ");
  await expect(page.getByRole("heading", { name: "Office", level: 2 })).toBeFocused();
  // Each Lobby row's button names its project.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Pause e2e-studio" })).toBeVisible();
});

test("pause and resume show at once in the HUD and in the Lobby", async ({ page }) => {
  const project = env("HQ_E2E_PROJECT");
  await open(page, `/p/${project}/home`);
  const run = page.getByTestId("run-state");
  await expect(run).toContainText("Running");
  await page.getByRole("button", { name: "Pause all" }).click();
  await expect(run).toContainText("Paused");
  await expect(page.getByTestId("home-idle")).toContainText("Resume");
  await page.getByRole("link", { name: "Lobby" }).click();
  const row = page
    .getByTestId("lobby-row")
    .filter({ has: page.getByRole("link", { name: "e2e-shop", exact: true }) });
  await expect(row.getByTestId("run-state")).toContainText("Paused");
  await row.getByRole("button", { name: "Resume" }).click();
  await expect(row.getByTestId("run-state")).toContainText("Running");
});

test("a narrow window has no horizontal scroll", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await open(page, `/p/${env("HQ_E2E_DEMO")}/home`);
  await expect(page.getByTestId("hud-agents")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${SHOTS}home-narrow-dark-en.png`, fullPage: true });
  await open(page, "/");
  const lobbyOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(lobbyOverflow).toBeLessThanOrEqual(0);
});

test("an unknown project or address says so and leads back to the Lobby", async ({ page }) => {
  await open(page, "/p/nope-000000/home");
  await expect(page.getByText("No project with this id")).toBeVisible();
  await page.goto(`${env("HQ_E2E_URL")}/p/nope-000000/whatever`);
  await expect(page.getByText("does not lead anywhere")).toBeVisible();
  await page.getByRole("link", { name: "Back to the Lobby" }).click();
  await expect(page.getByTestId("lobby-row")).toHaveCount(7);
});

test("the top bar is on every screen, the office too, and its project menu switches project (redesign R2)", async ({
  page,
}) => {
  await open(page, `/p/${env("HQ_E2E_DEMO")}`);
  const bar = page.getByTestId("top-bar");
  await expect(bar).toBeVisible();
  // On the office the bar sits above the canvas, never over it.
  const barBox = await bar.boundingBox();
  const officeBox = await page.getByTestId("office").boundingBox();
  expect(barBox).not.toBeNull();
  expect(officeBox).not.toBeNull();
  if (barBox !== null && officeBox !== null) {
    expect(officeBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  }
  await page
    .getByRole("navigation", { name: "Screens" })
    .getByRole("link", { name: "Plan" })
    .click();
  await expect(page.getByTestId("top-bar")).toBeVisible();
  // The project's name is the page's one level-1 heading, beside the menu's button.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("e2e-studio");
  // The project menu, by keyboard: it lists every project and the Lobby.
  const trigger = page.getByRole("button", { name: "e2e-studio: switch project" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /e2e-studio/u })).toContainText("This one");
  const others = menu
    .getByRole("menuitem")
    .filter({ hasNotText: "This one" })
    .filter({ hasNotText: "Lobby" });
  const other = (await others.first().textContent()) ?? "";
  await others.first().click();
  // Another project opens on the same screen.
  await expect(page).toHaveURL(/\/p\/[^/]+\/plan$/u);
  await expect(page).not.toHaveURL(new RegExp(`/p/${env("HQ_E2E_DEMO")}/`, "u"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(other.trim());
  // Focus goes to the new page's heading (announced), not back to the menu's button.
  await expect(page.getByRole("heading", { name: "Plan", level: 2 })).toBeFocused();
  await page.getByRole("button", { name: /switch project/u }).click();
  await page.getByRole("menuitem", { name: "Lobby" }).click();
  await expect(page).toHaveTitle("Lobby · KDSah HQ");
});
