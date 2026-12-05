import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";
import { usePasskey } from "./passkey.js";

/**
 * The Inbox (p3-05-inbox.md part B): one list with filters, a card per kind, and every decision
 * confirmed with the passkey through Chrome's virtual authenticator — the real WebAuthn ceremony.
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
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_INBOX")}/inbox#t=${env("HQ_E2E_TOKEN")}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("inbox-item").first()).toBeVisible();
};

/** Shows every item (so a decided one stays in view) and opens the one with this title. */
const openItem = async (page: Page, title: string): Promise<Locator> => {
  await page.getByText("All", { exact: true }).click();
  const item = page.getByTestId("inbox-item").filter({ hasText: title });
  const header = item.getByRole("button").first();
  if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  return item;
};

/** Opens HQ once with the token (kept for this tab), then follows a link like Telegram's (ADR 0063). */
const follow = async (page: Page, hash: string): Promise<void> => {
  await open(page);
  await page.goto(`${env("HQ_E2E_URL")}/p/${env("HQ_E2E_INBOX")}/inbox#${hash}`);
  // Same path, new fragment: the browser only jumps. A link from Telegram opens a fresh page.
  await page.reload();
  await page.locator("h1").first().waitFor();
  await expect(page.getByTestId("inbox-item").first()).toBeVisible();
};

test("a link to one item opens that item and gives it focus", async ({ page }) => {
  await follow(page, "act_quest1");
  const header = page
    .getByTestId("inbox-item")
    .filter({ hasText: "Should out-of-stock products stay visible" })
    .getByRole("button")
    .first();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(header).toBeFocused();
  // Only that one is open.
  await expect(page.locator('[data-inbox-header][aria-expanded="true"]')).toHaveCount(1);
});

test("a link to an item this project does not have opens the newest open item as usual", async ({
  page,
}) => {
  await follow(page, "act_nothere");
  await expect(page.locator('[data-inbox-header][aria-expanded="true"]')).toHaveCount(1);
  // The filter stays on open items.
  await expect(page.locator('[data-action-id="act_spec01"]')).toBeVisible();
});

for (const theme of ["dark", "light"] as const) {
  for (const lang of ["en", "hi"] as const) {
    test(`the Inbox list and a card (${theme}, ${lang}): no CSP violation`, async ({ page }) => {
      const violations = await watchCsp(page);
      await open(page, { theme, lang });
      await page.screenshot({ path: `${SHOTS}inbox-${theme}-${lang}.png`, fullPage: true });
      expect(await violations()).toEqual([]);
    });
  }
}

test("filters by kind and status; the newest open item is open first", async ({ page }) => {
  await open(page);
  const items = page.getByTestId("inbox-item");
  await expect(items.first().getByRole("button").first()).toHaveAttribute("aria-expanded", "true");
  const before = await items.count();
  const filters = page.getByRole("group", { name: "Filters" });
  await filters.getByRole("button", { name: /^Merge/u, pressed: false }).click();
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText("Product grid with filters");
  await filters.getByRole("button", { name: /^Merge/u, pressed: true }).click();
  await expect(items).toHaveCount(before);
});

test("a question is answered with the passkey", async ({ page }) => {
  const key = await usePasskey(page);
  await open(page);
  // Under the default "Needs you" filter: the decided item leaves the list and focus moves on.
  const item = page.getByTestId("inbox-item").filter({ hasText: "out-of-stock products" });
  await item.getByRole("button").first().click();
  await expect(item).toContainText("Show them greyed out");
  await page.screenshot({ path: `${SHOTS}inbox-question-dark-en.png`, fullPage: true });
  const before = await key.signCount();
  await item.getByLabel("Your answer").fill("Show them greyed out, with a note.");
  await item.getByRole("button", { name: "Send answer" }).click();
  await expect(item).toHaveCount(0);
  await expect(page.getByText("Decided: Should out-of-stock")).toBeAttached();
  // Focus lands on the next item (on the next frame when the item left before the answer came back).
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-inbox-header")))
    .toBe(true);
  expect(await key.signCount()).toBeGreaterThan(before);
  await page.getByText("Decided", { exact: true }).click();
  await expect(
    page.getByTestId("inbox-item").filter({ hasText: "out-of-stock products" }),
  ).toBeVisible();
});

test("an access request is allowed for this agent", async ({ page }) => {
  await usePasskey(page);
  await open(page);
  const item = await openItem(page, "registry.npmjs.org");
  await expect(item).toContainText("Installing the payment SDK");
  await item.getByText("This agent", { exact: true }).click();
  await item.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(item.getByTestId("resolved")).toContainText("Approved");
});

test("the spec shows in full with its questions, and is approved with the answers", async ({
  page,
}) => {
  await usePasskey(page);
  await open(page);
  const item = await openItem(page, "Review the spec");
  await expect(item.getByRole("region", { name: "The spec" })).toContainText("A small shop");
  await expect(item.getByLabel("Q1. Which payment provider?")).toHaveValue("Stripe test mode");
  await page.screenshot({ path: `${SHOTS}inbox-spec-dark-en.png`, fullPage: true });
  await item.getByLabel("Q1. Which payment provider?").fill("Razorpay test mode");
  await item.getByRole("button", { name: "Approve the spec with these answers" }).click();
  await expect(item.getByTestId("resolved")).toContainText("Approved");
});

test("the team card shows agents, estimate and the draft plan; it is approved with an edit", async ({
  page,
}) => {
  await usePasskey(page);
  await open(page, { theme: "light", lang: "hi" });
  await page.getByText("सब", { exact: true }).click();
  const item = page.getByTestId("inbox-item").filter({ hasText: "Approve the team and plan" });
  await item.getByRole("button").first().click();
  await expect(item.getByTestId("team-agents")).toContainText("backend-dev");
  await expect(item.getByTestId("draft-plan")).toContainText("Checkout page");
  await item.getByRole("button", { name: "टीम बदलें" }).click();
  await expect(item.getByTestId("team-edit")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}inbox-team-light-hi.png`, fullPage: true });
  // One name of two is refused until both are given.
  await item.getByLabel("नाम 1 (वैकल्पिक)").first().fill("Asha");
  await expect(item.getByRole("alert")).toContainText("frontend-dev");
  // Fewer agents than proposed, so the machine's agent limit (smaller on CI runners) never refuses it.
  await item.getByLabel("कितने").first().selectOption("1");
  await expect(item.getByRole("alert")).toHaveCount(0);
  await item.getByRole("button", { name: "इन बदलावों के साथ मंज़ूर करें" }).click();
  await expect(item.getByTestId("resolved")).toContainText("बदलावों के साथ मंज़ूर");
});

test("a merge shows its gates; without a git provider the diff says why and Merge waits", async ({
  page,
}) => {
  await usePasskey(page);
  await open(page);
  const item = await openItem(page, "Merge [M2-T01]");
  await expect(item.getByTestId("gates")).toContainText("HQ's checks");
  // The e2e daemon has no git provider: the diff cannot be read, so nothing unseen can be merged.
  await expect(item.getByTestId("error-note")).toContainText("could not do this right now");
  await expect(item.getByRole("button", { name: "Merge", exact: true })).toBeDisabled();
  await page.screenshot({ path: `${SHOTS}inbox-merge-dark-en.png`, fullPage: true });
  // Sending back reaches the daemon, which refuses plainly (no agents are run here).
  await item.getByRole("button", { name: "Send back to its author" }).click();
  await expect(item.getByRole("alert")).toContainText("No agents or git provider");
});

test("a milestone review shows its text and is sent back", async ({ page }) => {
  await usePasskey(page);
  await open(page);
  const item = await openItem(page, "Review milestone M1");
  await expect(item.getByRole("region", { name: "The milestone review" })).toContainText(
    "health route answers 200",
  );
  await item.getByLabel("What should change").fill("Add the README line first.");
  await item.getByRole("button", { name: "Send back" }).click();
  await expect(item.getByTestId("resolved")).toContainText("Sent back");
});

test("an escalation shows the findings and is sent back with a note", async ({ page }) => {
  await usePasskey(page);
  await open(page);
  const item = await openItem(page, "keeps failing the security gate");
  await expect(item.getByTestId("gates")).toContainText("trusts the price the client sends");
  await page.screenshot({ path: `${SHOTS}inbox-escalation-dark-en.png`, fullPage: true });
  await expect(item.getByRole("button", { name: "Send back with this note" })).toBeDisabled();
  await item.getByLabel("Note").fill("Read prices on the server, then push again.");
  await item.getByRole("button", { name: "Send back with this note" }).click();
  await expect(item.getByTestId("resolved")).toContainText("Answered");
});

test("budget, sign-in and stuck-agent notices are marked done", async ({ page }) => {
  await usePasskey(page);
  await open(page);
  for (const title of ["today's budget", "must sign in", "kabir is stuck"]) {
    const item = await openItem(page, title);
    await item.getByRole("button", { name: "Done", exact: true }).click();
    await expect(item.getByTestId("resolved")).toContainText("Approved");
  }
});
