import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/** The PRD screen (p3-06-prd-plan.md part A): documents in, the spec, the answers, milestone reviews. */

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
  await page.goto(`${env("HQ_E2E_URL")}/p/${projectId}/prd#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("spec")).toBeVisible();
};

test("documents go to the lead: a Markdown file and pasted text, checked before sending", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await open(page, env("HQ_E2E_DOCS"));
  await expect(page.getByText("No documents yet")).toBeVisible();
  await page.getByLabel("Files").setInputFiles([
    { name: "PRD.md", mimeType: "text/markdown", buffer: Buffer.from("# Shop\n\nA small shop.") },
    { name: "mock.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) },
  ]);
  await expect(page.getByRole("alert")).toContainText("mock.png: only Markdown");
  await page.getByLabel("Name of the pasted text").fill("Call notes");
  await page.getByLabel("Paste text").fill("Guests can check out without an account.");
  await page.getByRole("button", { name: "Add to the list" }).click();
  const list = page.getByTestId("upload-list");
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await page.screenshot({ path: `${SHOTS}prd-upload-dark-en.png`, fullPage: true });
  await page.getByRole("button", { name: "Send to the lead (2)" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sent 2 documents" })).toBeVisible();
  // The spec panel lists what the lead now works from, from the live stream.
  // HQ stores them numbered, with safe names.
  await expect(page.getByTestId("inputs")).toContainText("01-prd.md");
  await expect(page.getByTestId("inputs").getByRole("listitem")).toHaveCount(2);
  expect(await violations()).toEqual([]);
});

test("while a spec waits or once it is approved, uploading says why it is closed", async ({
  page,
}) => {
  await open(page, env("HQ_E2E_INBOX"));
  await expect(page.getByTestId("upload-closed")).toBeVisible();
  await expect(page.getByLabel("Files")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "The spec in full" })).toContainText(
    "A small shop",
  );
});

test("an approved spec shows the answers in full; uploading is closed", async ({ page }) => {
  await open(page, env("HQ_E2E_BLOG"));
  await expect(page.getByTestId("upload-closed")).toContainText("spec is approved");
  await expect(page.getByTestId("spec")).toContainText("Approved");
  await expect(page.getByTestId("inputs")).toContainText("01-brief.md");
  await expect(page.getByTestId("answers")).toContainText("No comments in the first version.");
});

test("a milestone review opens in full", async ({ page }) => {
  await open(page, env("HQ_E2E_INBOX"));
  const reviews = page.getByTestId("reviews");
  await reviews.getByRole("button", { name: "Read the review" }).click();
  await expect(page.getByRole("region", { name: "Review of M1" })).toContainText(
    "health route answers 200",
  );
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`PRD screen screenshot (${theme}, ${lang})`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, env("HQ_E2E_INBOX"), { theme, lang });
      await expect(page.getByTestId("inputs")).toBeVisible();
      await page.screenshot({ path: `${SHOTS}prd-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}
