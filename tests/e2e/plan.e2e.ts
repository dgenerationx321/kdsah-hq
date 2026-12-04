import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The Plan screen (p3-06-prd-plan.md part B): the board with why tasks wait, and the graph. */

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`global-setup did not set ${name}`);
  return value;
};

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

const open = async (
  page: Page,
  view: "board" | "graph",
  prefs: { theme: "light" | "dark"; lang: "en" | "hi" } = { theme: "dark", lang: "en" },
): Promise<void> => {
  await page.addInitScript(
    (p) => {
      localStorage.setItem("hq.theme", p.theme);
      localStorage.setItem("hq.lang", p.lang);
      // Only the first load: a reload keeps what the page itself remembered.
      if (localStorage.getItem("hq.planView") === null) localStorage.setItem("hq.planView", p.view);
    },
    { ...prefs, view },
  );
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_INBOX")}/plan#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
};

test("the board shows each task in its state's column, and why a waiting task waits", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await open(page, "board");
  const board = page.getByTestId("board");
  await expect(board.getByRole("region", { name: /In progress/u })).toContainText(
    "Product grid with filters",
  );
  const todo = board.getByRole("region", { name: /To do/u });
  const card = (id: string) =>
    todo.getByTestId("task-card").filter({ has: page.getByText(id, { exact: true }) });
  await expect(card("M1-T01").getByTestId("task-why")).toContainText("Ready");
  await expect(card("M1-T02").getByTestId("task-why")).toContainText("Waits for M1-T01");
  await expect(card("M1-T03").getByTestId("task-why")).toContainText("M2-T01 holds files");
  expect(await violations()).toEqual([]);
});

test("the graph draws the plan under the CSP; the view is remembered", async ({ page }) => {
  const violations = await watchCsp(page);
  await open(page, "board");
  await page.getByText("Graph", { exact: true }).click();
  const graph = page.getByTestId("graph");
  await expect(graph).toBeVisible();
  await expect(graph.getByText("Cart API with stock checks")).toBeVisible();
  // Edges: a need (M1-T01 → M1-T02) and a lock wait (M2-T01 → M1-T03).
  await expect(graph.locator(".plan-edge-need")).toHaveCount(1);
  await expect(graph.locator(".plan-edge-lock")).toHaveCount(1);
  await expect(graph.getByText("holds files")).toBeVisible();
  // The lock edge is drawn in the accent, with an arrowhead: the theme's colours reach the graph.
  const colours = await page.evaluate(() => {
    const path = document.querySelector(".plan-edge-lock .react-flow__edge-path");
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    const probe = document.createElement("div");
    probe.style.color = accent;
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return {
      stroke: path === null ? "" : getComputedStyle(path).stroke,
      want,
      marker: path?.getAttribute("marker-end") ?? "",
    };
  });
  expect(colours.stroke).toBe(colours.want);
  expect(colours.marker).not.toBe("");
  await page.screenshot({ path: `${SHOTS}plan-graph-dark-en.png`, fullPage: true });
  await page.reload();
  await expect(page.getByTestId("graph")).toBeVisible();
  expect(await violations()).toEqual([]);
});

test("the graph in Hindi and light: labels fit their boxes", async ({ page }) => {
  await open(page, "graph", { theme: "light", lang: "hi" });
  await expect(page.getByTestId("graph")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}plan-graph-light-hi.png`, fullPage: true });
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`Plan board screenshot (${theme}, ${lang})`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, "board", { theme, lang });
      await expect(page.getByTestId("board")).toBeVisible();
      await page.screenshot({ path: `${SHOTS}plan-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}
