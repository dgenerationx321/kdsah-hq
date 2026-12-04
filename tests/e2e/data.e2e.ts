import { expect, test } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The data layer (ADR 0048) against a real daemon: token, snapshot, live deltas, a second tab. */

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined) throw new Error(`global-setup did not set ${name}`);
  return value;
};

test("the token leaves the address bar, the project loads and follows live changes", async ({
  page,
  request,
}) => {
  const violations = await watchCsp(page);
  const base = env("HQ_E2E_URL");
  const home = `${base}/p/${env("HQ_E2E_PROJECT")}/home`;
  await page.goto(`${home}#t=${env("HQ_E2E_TOKEN")}`);
  await expect(page).toHaveURL(home);
  await expect(page.getByTestId("connection")).toHaveText("Live");
  const run = page.getByTestId("run-state");
  await expect(run).toContainText("Running");
  // A change on the daemon reaches the page by WebSocket (the project status projection, ADR 0049).
  const auth = { authorization: `Bearer ${env("HQ_E2E_TOKEN")}` };
  const project = `${base}/api/projects/${env("HQ_E2E_PROJECT")}`;
  expect((await request.post(`${project}/pause`, { headers: auth })).status()).toBe(200);
  await expect(run).toContainText("Paused");
  expect((await request.post(`${project}/resume`, { headers: auth })).status()).toBe(200);
  await expect(run).toContainText("Running");
  expect(await violations()).toEqual([]);
});

test("a second tab without the token gets it from the first", async ({ context }) => {
  const base = env("HQ_E2E_URL");
  const home = `${base}/p/${env("HQ_E2E_PROJECT")}/home`;
  const first = await context.newPage();
  await first.goto(`${home}#t=${env("HQ_E2E_TOKEN")}`);
  await expect(first.getByTestId("connection")).toHaveText("Live");
  const second = await context.newPage();
  await second.goto(home);
  await expect(second.getByTestId("connection")).toHaveText("Live");
});

test("without a valid token the page says how to open HQ", async ({ page }) => {
  const base = env("HQ_E2E_URL");
  await page.goto(`${base}/#t=wrongwrongwrongwrongwrongwrong`);
  await expect(page.getByRole("alert")).toContainText("npx kdsah-hq");
  await page.goto(`${base}/`);
  await expect(page.getByRole("alert")).toContainText("npx kdsah-hq");
});
