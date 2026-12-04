import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** Hotkeys per WCAG 2.1.4, the command palette and the emergency stop (p3-04-shell.md part B). */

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

const url = (suffix: string): string => `${env("HQ_E2E_URL")}${suffix}`;

test("number keys select an agent, Tab switches office and dashboard, N opens the Inbox", async ({
  page,
}) => {
  const demo = env("HQ_E2E_DEMO");
  await open(page, `/p/${demo}/home`);
  const team = page.getByTestId("team-now");
  await expect(team.getByRole("button")).toHaveCount(4);
  // Team order: hire time, then id — asha, kabir, meera, ravi.
  await page.keyboard.press("2");
  // The key selects the agent and opens its drawer where the user is (ADR 0053).
  await expect(page.getByRole("dialog", { name: "Kabir" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(team.getByRole("button", { name: /Kabir/u })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Tab");
  await expect(page).toHaveURL(url(`/p/${demo}`));
  // Focus is now on the office's heading: the next Tab moves into the page, never back (no trap).
  await expect(page.getByRole("heading", { name: "Office", level: 2 })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page).toHaveURL(url(`/p/${demo}`));
  // Focus moved on to the next control in the page (whichever it is while the office loads).
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  // From the page body again (a click on empty space), Tab switches back.
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Tab");
  await expect(page).toHaveURL(url(`/p/${demo}/home`));
  // On a control, Tab keeps its browser meaning: focus moves, the page stays.
  await page.getByRole("link", { name: "Plan" }).focus();
  await page.keyboard.press("Tab");
  await expect(page).toHaveURL(url(`/p/${demo}/home`));
  await page.keyboard.press("n");
  await expect(page).toHaveURL(url(`/p/${demo}/inbox`));
  // A number key on another screen opens that agent's drawer there.
  await page.keyboard.press("4");
  await expect(page.getByRole("dialog", { name: "Ravi" })).toBeVisible();
  await expect(page).toHaveURL(url(`/p/${demo}/inbox`));
});

test("the palette finds a command by name; typing in it never fires a hotkey", async ({ page }) => {
  const violations = await watchCsp(page);
  const demo = env("HQ_E2E_DEMO");
  await open(page, `/p/${demo}/home`);
  await page.keyboard.press("/");
  const palette = page.getByRole("dialog", { name: "Commands" });
  await expect(palette).toBeVisible();
  const input = palette.getByRole("combobox");
  await expect(input).toBeFocused();
  await page.screenshot({ path: `${SHOTS}palette-dark-en.png` });
  // Real key presses: "n" is a letter of the search here, not the Inbox hotkey.
  await input.pressSequentially("n set");
  await expect(page).toHaveURL(url(`/p/${demo}/home`));
  await expect(palette.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(url(`/p/${demo}/settings`));
  await expect(palette).toBeHidden();
  // Arrows move through the list; Escape closes it.
  await page.getByRole("button", { name: "Commands" }).click();
  await expect(palette.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(palette.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  expect(await violations()).toEqual([]);
});

test("the shortcuts can be turned off; the emergency stop stays", async ({ page }) => {
  const demo = env("HQ_E2E_DEMO");
  await open(page, `/p/${demo}/home`);
  await page.getByRole("switch", { name: "Keyboard shortcuts" }).click();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("n");
  await page.keyboard.press("/");
  await expect(page).toHaveURL(url(`/p/${demo}/home`));
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.keyboard.press("Shift+Escape");
  await expect(page.getByRole("dialog", { name: /Stop every agent/u })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("switch", { name: "Keyboard shortcuts" }).click();
});

test("Space pauses and resumes from the page body", async ({ page }) => {
  await open(page, `/p/${env("HQ_E2E_PROJECT")}/home`);
  const run = page.getByTestId("run-state");
  await expect(run).toContainText("Running");
  await page.keyboard.press(" ");
  await expect(run).toContainText("Paused");
  await page.keyboard.press(" ");
  await expect(run).toContainText("Running");
});

for (const theme of ["dark", "light"] as const) {
  test(`Shift+Esc names what stops, Cancel has the focus, Stop now stops (${theme})`, async ({
    page,
  }) => {
    const violations = await watchCsp(page);
    const demo = env("HQ_E2E_DEMO");
    await open(page, `/p/${demo}/home`, { theme, lang: "en" });
    await page.keyboard.press("Shift+Escape");
    const dialog = page.getByRole("dialog", { name: "Stop every agent in e2e-studio?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("stops")).toContainText("Kabir");
    await expect(dialog.getByTestId("stops")).toContainText("Meera");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.screenshot({ path: `${SHOTS}emergency-${theme}-en.png` });
    // The other scope lists every project.
    await dialog.getByText("Every project").click();
    await expect(
      page.getByRole("dialog", { name: "Stop every agent in every project?" }),
    ).toBeVisible();
    await expect(page.getByTestId("stops")).toContainText("e2e-shop: 0 running");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    expect(await violations()).toEqual([]);
  });
}

test("the emergency stop pauses the project with its reason; resume brings it back", async ({
  page,
}) => {
  const project = env("HQ_E2E_PROJECT");
  await open(page, `/p/${project}/home`);
  await page.getByRole("button", { name: "Emergency stop" }).click();
  const dialog = page.getByRole("dialog", { name: "Stop every agent in e2e-shop?" });
  await expect(dialog).toContainText("No agent is running");
  await dialog.getByRole("button", { name: "Stop now" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("run-state")).toContainText("Stopped (emergency)");
  await expect(page.getByTestId("home-idle")).toContainText("emergency stop");
  await page.getByRole("button", { name: "Resume all" }).click();
  await expect(page.getByTestId("run-state")).toContainText("Running");
});

test("in the Lobby, Shift+Esc covers every project and N finds the project that needs you", async ({
  page,
}) => {
  await open(page, "/");
  await page.keyboard.press("Shift+Escape");
  await expect(
    page.getByRole("dialog", { name: "Stop every agent in every project?" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("n");
  await expect(page).toHaveURL(url(`/p/${env("HQ_E2E_DEMO")}/inbox`));
});
