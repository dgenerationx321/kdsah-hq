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
  await page.goto(`${base}/#t=${env("HQ_E2E_TOKEN")}`);
  await expect(page).toHaveURL(`${base}/`);
  const connection = page.getByTestId("connection");
  await expect(connection).toHaveText("Live");
  const figures = page.getByTestId("project-figures");
  await expect(figures).toContainText("Agents at once: up to 3");
  // A change on the daemon (a narrowing settings change needs no passkey) reaches the page by WebSocket.
  const auth = { authorization: `Bearer ${env("HQ_E2E_TOKEN")}` };
  const url = `${base}/api/projects/${env("HQ_E2E_PROJECT")}/settings`;
  const current = (await (await request.get(url, { headers: auth })).json()) as {
    settings: { limits: Record<string, unknown> };
  };
  const res = await request.put(url, {
    headers: auth,
    data: {
      settings: { ...current.settings, limits: { ...current.settings.limits, maxParallel: 1 } },
    },
  });
  expect(res.status()).toBe(200);
  await expect(figures).toContainText("Agents at once: up to 1");
  expect(await violations()).toEqual([]);
});

test("a second tab without the token gets it from the first", async ({ context }) => {
  const base = env("HQ_E2E_URL");
  const first = await context.newPage();
  await first.goto(`${base}/#t=${env("HQ_E2E_TOKEN")}`);
  await expect(first.getByTestId("connection")).toHaveText("Live");
  const second = await context.newPage();
  await second.goto(`${base}/`);
  await expect(second.getByTestId("connection")).toHaveText("Live");
});

test("without a valid token the page says how to open HQ", async ({ page }) => {
  const base = env("HQ_E2E_URL");
  await page.goto(`${base}/#t=wrongwrongwrongwrongwrongwrong`);
  await expect(page.getByRole("alert")).toContainText("npx kdsah-hq");
  await page.goto(`${base}/`);
  await expect(page.getByRole("alert")).toContainText("npx kdsah-hq");
});
