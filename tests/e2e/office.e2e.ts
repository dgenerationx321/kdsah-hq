import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The office renderer (p3-10-office-engine.md part B; §1.15, §1.16). */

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
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("office")).toHaveAttribute("data-ready", "true", {
    timeout: 20_000,
  });
};

test("the office draws the team at its desks with WebGL, under the CSP", async ({ page }) => {
  const violations = await watchCsp(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page);
  const office = page.getByTestId("office");
  await expect(office.locator("canvas")).toBeVisible();
  // The demo team (four agents) is in the office and in the screen readers' list.
  await expect(office).toHaveAttribute("data-agents", "4");
  await expect(office.getByRole("listitem")).toHaveCount(4);
  await expect(office).toHaveAttribute("aria-label", "The office: 4 agents at work");
  // The canvas really shows the room: a detailed picture, not one flat fill (a flat fill compresses to
  // almost nothing as PNG).
  const shot = await office.locator("canvas").screenshot();
  expect(shot.byteLength).toBeGreaterThan(8000);
  expect(errors).toEqual([]);
  expect(await violations()).toEqual([]);
});

test("idle, the office runs at 30 frames a second at most, and stops in a hidden tab", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  await expect(office).toHaveAttribute("data-max-fps", "30");
  await expect(office).toHaveAttribute("data-running", "true");
  await expect
    .poll(async () => Number(await office.getAttribute("data-fps")), { timeout: 5000 })
    .toBeGreaterThan(0);
  expect(Number(await office.getAttribute("data-fps"))).toBeLessThanOrEqual(32);
  // The tab goes to the background.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(office).toHaveAttribute("data-running", "false");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(office).toHaveAttribute("data-running", "true");
});

test("from the focused office canvas, Tab switches to the dashboard (ADR 0050)", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  await office.focus();
  await expect(office).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page).toHaveURL(new RegExp(`/p/${env("HQ_E2E_DEMO")}/home`, "u"));
  await expect(page.getByRole("heading", { name: "Home", level: 2 })).toBeFocused();
});

test("the office shows what needs the user, and a click on an agent opens its drawer", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  // Two Inbox items wait on two agents: a red ! over each and the dot on the user's desk; one
  // milestone done is ticked on the whiteboard (§1.15).
  await expect
    .poll(async () => JSON.parse((await office.getAttribute("data-scene")) ?? "{}") as object)
    .toMatchObject({ inboxDot: true, bubbles: 2, ticks: 1 });
  const points = JSON.parse((await office.getAttribute("data-points")) ?? "{}") as Record<
    string,
    { x: number; y: number }
  >;
  const kabir = points.kabir;
  expect(kabir).toBeDefined();
  if (kabir === undefined) return;
  await office.locator("canvas").click({ position: kabir });
  await expect(page.getByRole("dialog", { name: "Kabir" })).toBeVisible();
});

test("the dashboard paints first while the office loads (§1.16)", async ({ page }) => {
  // Hold the renderer's chunk back, so the loading moment can be seen.
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/assets\/render-[^/]+\.js$/u, async (route) => {
    await held;
    await route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem("hq.theme", "dark");
    localStorage.setItem("hq.lang", "en");
  });
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_DEMO")}#t=${env("HQ_E2E_TOKEN")}`);
  const loading = page.getByTestId("office-loading");
  await expect(loading).toBeVisible();
  await expect(loading).toContainText("The office is loading");
  await expect(loading.getByTestId("team-now")).toBeVisible();
  release();
  await expect(page.getByTestId("office")).toHaveAttribute("data-ready", "true", {
    timeout: 20_000,
  });
  await expect(loading).toHaveCount(0);
});

test("labels over the canvas: the agent under the pointer and the selected one", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  await expect.poll(async () => (await office.getAttribute("data-points")) ?? "{}").not.toBe("{}");
  const points = JSON.parse((await office.getAttribute("data-points")) ?? "{}") as Record<
    string,
    { x: number; y: number }
  >;
  const meera = points.meera;
  expect(meera).toBeDefined();
  if (meera === undefined) return;
  const box = await office.locator("canvas").boundingBox();
  expect(box).not.toBeNull();
  if (box === null) return;
  await page.mouse.move(box.x + meera.x, box.y + meera.y);
  await expect(page.getByTestId("office-marks")).toContainText("Meera");
  // A number key selects an agent: its ring and its name stay after the drawer closes.
  await page.mouse.move(box.x + 2, box.y + 2);
  await office.focus();
  await page.keyboard.press("2");
  await expect(page.getByRole("dialog", { name: "Kabir" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(office).toHaveAttribute("data-selected", "kabir");
  await expect(page.getByTestId("office-marks")).toContainText("Kabir");
});

test("achievements show, and night falls at night (§1.15)", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-05T23:30:00") });
  await open(page);
  // The demo has merged PRs: the first-merge achievement.
  await expect(page.getByTestId("achievements")).toContainText("First PR merged");
  await expect(page.getByTestId("office")).toHaveAttribute("data-shade", "0.4");
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Office screenshot (${theme}, ${lang})`, async ({ page }) => {
      // Daytime, so the screenshots do not change with the clock (night shades the room).
      await page.clock.install({ time: new Date("2026-12-05T11:00:00") });
      const violations = await watchCsp(page);
      await open(page, { theme, lang });
      await page.screenshot({ path: `${SHOTS}office-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}

test("rooms are labelled and open their screen; the view zooms and moves (redesign R3b)", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  const canvas = office.locator("canvas");
  const box = await canvas.boundingBox();
  if (box === null) throw new Error("no canvas");
  const rooms = async () =>
    JSON.parse((await office.getAttribute("data-rooms")) ?? "{}") as Record<
      string,
      { x: number; y: number }
    >;
  await expect.poll(async () => Object.keys(await rooms()).length).toBe(7);
  // The wheel scrolls the page; Ctrl + wheel (a trackpad pinch) zooms around the pointer.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(300);
  await expect(office).toHaveAttribute("data-zoom", "1");
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(300);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -200);
  await page.keyboard.up("Control");
  await expect.poll(async () => Number(await office.getAttribute("data-zoom"))).toBeGreaterThan(1);
  await office.focus();
  await page.keyboard.press("0");
  await expect(office).toHaveAttribute("data-zoom", "1");
  // Zoom in with the button and the keyboard; the whole office comes back with "Whole office" and 0.
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(async () => Number(await office.getAttribute("data-zoom"))).toBeGreaterThan(1);
  await office.focus();
  await page.keyboard.press("+");
  const zoomed = Number(await office.getAttribute("data-zoom"));
  await expect
    .poll(async () => Number(await office.getAttribute("data-zoom")))
    .toBeGreaterThanOrEqual(zoomed);
  // A drag moves the view (the war room's label moves with it) and opens no drawer.
  const before = (await rooms()).warRoom;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await rooms()).warRoom?.x).not.toBe(before?.x);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await office.focus();
  await page.keyboard.press("0");
  await expect(office).toHaveAttribute("data-zoom", "1");
  // The war room's label opens the plan.
  await expect.poll(async () => (await rooms()).warRoom).toBeDefined();
  const war = (await rooms()).warRoom;
  if (war === undefined) throw new Error("no war room label");
  // The wheel above scrolled the page: measure the canvas again.
  const now = await canvas.boundingBox();
  if (now === null) throw new Error("no canvas");
  // Every label lies inside the canvas, the top rooms' too (their wall is the office's top edge).
  for (const c of Object.values(await rooms())) {
    expect(c.y).toBeGreaterThan(0);
    expect(c.x).toBeGreaterThan(0);
    expect(c.x).toBeLessThan(now.width);
  }
  await page.mouse.click(now.x + war.x, now.y + war.y);
  await expect(page).toHaveURL(/\/plan$/u);
});

test("hovering an agent shows its name and the task it works on (redesign R3b)", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  await expect.poll(async () => (await office.getAttribute("data-points")) ?? "{}").not.toBe("{}");
  const points = JSON.parse((await office.getAttribute("data-points")) ?? "{}") as Record<
    string,
    { x: number; y: number }
  >;
  const box = await office.locator("canvas").boundingBox();
  if (box === null) throw new Error("no canvas");
  // Meera works on M2-T01 (the demo seed): her label names the task.
  const meera = points.meera;
  if (meera === undefined) throw new Error("no Meera");
  await page.mouse.move(box.x + meera.x, box.y + meera.y);
  await expect(page.getByTestId("office-marks")).toContainText("Meera · M2-T01");
});

test("an agent waiting on the user waves until the Inbox shows its item (redesign R4)", async ({
  page,
}) => {
  await open(page);
  const office = page.getByTestId("office");
  const frames = async () =>
    JSON.parse((await office.getAttribute("data-frames")) ?? "{}") as Record<string, string>;
  // Meera's question and Kabir's access request wait on the user (the demo seed): both wave.
  await expect.poll(async () => (await frames()).meera).toMatch(/^wave-/u);
  await expect.poll(async () => (await frames()).kabir).toMatch(/^wave-/u);
  // The Inbox shows them; back in the office they stand at their desks (the "!" stays).
  const nav = page.getByRole("navigation", { name: "Screens" });
  await nav.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox$/u);
  await expect(
    page.getByText("Should out-of-stock products stay visible in the grid?").first(),
  ).toBeVisible();
  await nav.getByRole("link", { name: "Office" }).click();
  await expect(office).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
  await expect.poll(async () => (await frames()).meera).toBe("down-stand");
  await expect.poll(async () => (await frames()).kabir).toBe("down-stand");
});

test("with reduced motion an agent waiting on the user holds a hand up, still (redesign R4)", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("hq.motion", "reduced");
  });
  await open(page);
  const office = page.getByTestId("office");
  await expect
    .poll(
      async () =>
        (JSON.parse((await office.getAttribute("data-frames")) ?? "{}") as Record<string, string>)
          .meera,
    )
    .toBe("hand-up");
});

test("the right panel: the team's status, the lead's card and quick actions (redesign R5)", async ({
  page,
}) => {
  await open(page);
  const panel = page.getByRole("complementary", { name: "The team and quick actions" });
  await expect(panel).toBeVisible();
  const team = panel.getByTestId("panel-team");
  await expect(team.getByRole("button")).toHaveCount(4);
  // Pointing at a row marks its agent in the office.
  const office = page.getByTestId("office");
  await team.getByRole("button", { name: /Ravi/u }).hover();
  await expect(office).toHaveAttribute("data-selected", "ravi");
  // A row opens the agent's drawer.
  await team.getByRole("button", { name: /Kabir/u }).click();
  await expect(page.getByRole("dialog", { name: "Kabir" })).toBeVisible();
  await page.keyboard.press("Escape");
  // The lead's card names the lead and where the spec stands.
  await expect(panel.getByTestId("panel-lead")).toContainText("Asha");
  await expect(panel.getByTestId("panel-lead")).not.toContainText("Nothing said yet");
  // A quick action leads to its screen.
  await panel.getByRole("link", { name: "Send a PRD or notes" }).click();
  await expect(page).toHaveURL(/\/prd$/u);
});

test("the owner talks to the lead in a chat, like a messenger (ADR 0089)", async ({ page }) => {
  const violations = await watchCsp(page);
  await open(page);
  const panel = page.getByRole("complementary", { name: "The team and quick actions" });
  const chat = panel.getByTestId("lead-chat");
  await expect(chat).toContainText("Ask Asha how the work stands");
  // The quick action leads to the box; Enter sends, Shift+Enter is a new line.
  await panel.getByRole("button", { name: "Talk to the lead" }).click();
  const box = chat.getByRole("textbox", { name: "Write to Asha…" });
  await expect(box).toBeFocused();
  await box.fill("How far is the work?");
  await box.press("Shift+Enter");
  await box.pressSequentially("Who is on the cart?");
  await box.press("Enter");
  const mine = chat.locator('[data-from="user"]').last();
  await expect(mine).toContainText("How far is the work?");
  await expect(mine).toContainText("Who is on the cart?");
  await expect(mine).toContainText("Sent"); // the tick, said for screen readers
  // "Replying" shows only while the lead is at work on it (it is idle here), never for ever.
  await expect(chat).not.toContainText("Asha is replying…");
  await expect(box).toHaveValue("");
  await panel.screenshot({ path: `${SHOTS}office-chat-dark-en.png` });
  expect(await violations()).toEqual([]);
});

test("the cards under the office: a question to answer, what happened, the work (redesign R6)", async ({
  page,
}) => {
  await open(page);
  const cards = page.getByRole("region", {
    name: "Under the office: a question, what happened, the work in progress",
  });
  await expect(cards).toBeVisible();
  // Meera's question (the demo seed), answered right here with the Inbox's own card.
  const question = cards.getByTestId("card-question");
  await expect(question).toContainText("Meera");
  await expect(question).toContainText("Should out-of-stock products stay visible in the grid?");
  await expect(question.getByRole("textbox")).toBeVisible();
  // What happened, newest first, and the whole timeline one click away.
  await expect(cards.getByTestId("card-recent").getByRole("listitem").first()).toBeVisible();
  // The work under way: Meera's task, its stage.
  await expect(cards.getByTestId("card-tasks")).toContainText("M2-T01");
  await expect(cards.getByTestId("card-tasks")).toContainText("Meera · In progress");
  await cards.getByRole("link", { name: "The whole plan" }).click();
  await expect(page).toHaveURL(/\/plan$/u);
});
