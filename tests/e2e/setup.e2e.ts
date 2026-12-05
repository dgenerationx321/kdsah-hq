import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { watchCsp } from "./csp.js";

/**
 * The setup wizard (P3-13 part B, ADR 0064) on a fresh machine: its own daemon and home (the shared one
 * is already set up), the real OS detection and prerequisite checks of this runner; accounts are
 * in-memory, the repository is local and the passkey is Chrome's virtual authenticator.
 */

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

interface Fresh {
  url: string;
  token: string;
  repo: string;
  /** Whether this runner has every required tool (the real checks decide what the wizard shows). */
  toolsOk: boolean;
  stop: () => Promise<void>;
}

let fresh: Fresh;

test.beforeAll(async () => {
  const uiDist = fileURLToPath(new URL("../../packages/ui/dist", import.meta.url));
  const { createHarness } = await import("@kdsah-hq/daemon/testing");
  const h = createHarness();
  const daemon = await h.daemon(h.home(), { uiDist });
  const repo = await h.repo("e2e-wizard");
  // A Next.js project: its stack domain is asked about after the passkey.
  writeFileSync(join(repo, "package.json"), JSON.stringify({ dependencies: { next: "15.0.0" } }));
  const checks = (await (await h.api(daemon, "/api/setup/checks")).json()) as { ok: boolean };
  fresh = {
    url: `http://localhost:${String(daemon.port)}`,
    token: daemon.browserToken,
    repo,
    toolsOk: checks.ok,
    stop: () => h.cleanup(),
  };
});

test.afterAll(async () => {
  await fresh.stop();
});

test.describe.configure({ mode: "serial" });

const open = async (
  page: Page,
  path: string,
  prefs: { theme: "light" | "dark"; lang: "en" | "hi" } = { theme: "dark", lang: "en" },
): Promise<void> => {
  await page.addInitScript((p) => {
    localStorage.setItem("hq.theme", p.theme);
    localStorage.setItem("hq.lang", p.lang);
  }, prefs);
  await page.goto(`${fresh.url}${path}#t=${fresh.token}`);
  await page.locator("h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
};

const steps = (page: Page) => page.getByTestId("setup-steps");
const current = (page: Page) => steps(page).locator('[aria-current="step"]');
/** The Lobby's own question to HQ, answered (it decides whether to go to the wizard). */
const lobbyAsked = (page: Page) =>
  page.waitForResponse((r) => r.url().includes("/api/setup/state"));
const step = (page: Page, name: string | RegExp) => steps(page).getByRole("button", { name });

test("a first run goes from the Lobby to the wizard, with this machine's real checks", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await open(page, "/");
  await expect(page).toHaveURL(`${fresh.url}/setup`);
  // It opens at the first step not done: the tools if this runner lacks one, else the sandbox.
  // The real checks can take a while on a cold runner.
  await expect(current(page)).toContainText(fresh.toolsOk ? "Where agents run" : "Tools", {
    timeout: 30_000,
  });
  await expect(page.getByRole("heading", { name: "Set up KDSah-HQ", level: 1 })).toBeVisible();
  await step(page, /This computer/).click();
  await expect(current(page)).toContainText("This computer");
  await expect(page.getByTestId("setup-machine")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}setup-machine-dark-en.png`, fullPage: true });
  await step(page, /Tools/).click();
  const checks = page.getByTestId("setup-checks");
  await expect(checks.getByTestId("check-node")).toBeVisible();
  await expect(checks.getByTestId("check-git")).toContainText("Installed");
  await page.screenshot({ path: `${SHOTS}setup-tools-dark-en.png`, fullPage: true });
  expect(await violations()).toEqual([]);
});

test("going back to the Lobby on purpose stays there; Back never loops", async ({ page }) => {
  await open(page, "/");
  await expect(page).toHaveURL(`${fresh.url}/setup`);
  const asked = lobbyAsked(page);
  await page.getByRole("link", { name: "Back to the Lobby" }).click();
  await asked;
  await expect(page).toHaveURL(`${fresh.url}/`);
  await expect(page.getByRole("heading", { name: "Projects", level: 2 })).toBeVisible();
});

test("sandbox, repository, AI account and passkey, each ticked as it is done", async ({ page }) => {
  await open(page, "/setup", { theme: "light", lang: "en" });
  await step(page, /Where agents run/).click();
  await page.getByText("Lite", { exact: true }).click();
  await page.getByRole("button", { name: "Run new agents in Lite" }).click();
  await expect(page.getByText("Checked: this step is done.")).toBeVisible();
  // Focus moved to what says so, and the rail ticks the step.
  await expect(
    page.getByRole("status").filter({ hasText: "Checked: this step is done." }),
  ).toBeFocused();
  await expect(step(page, /Where agents run/)).toContainText("done");

  await step(page, /Repository/).click();
  await page.getByLabel("Folder", { exact: true }).fill(fresh.repo);
  await page.getByRole("button", { name: "Connect this folder" }).click();
  await expect(page.getByTestId("setup-connected")).toContainText("Connected: e2e-wizard.");
  await expect(page.getByTestId("setup-connected")).toContainText("Detected: Next.js.");
  await expect(page).toHaveURL(/\/setup\?project=e2e-wizard-[0-9a-f]{6}$/u);
  await expect(step(page, /Repository/)).toContainText("done");

  await step(page, /AI accounts/).click();
  await page.getByLabel("Name", { exact: false }).first().fill("Claude");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByTestId("setup-ai-accounts")).toContainText("Connected so far: 1");

  await step(page, /Your passkey/).click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.getByRole("button", { name: "Create my passkey" }).click();
  await expect(page.getByRole("link", { name: "Manage passkeys" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}setup-passkey-light-en.png`, fullPage: true });

  // Allowing the detected stack's domain is confirmed with that passkey.
  await step(page, /Network for your stack/).click();
  await page.getByRole("switch", { name: "Allow nextjs.org (Next.js)" }).click();
  await page.getByRole("button", { name: "Allow with my passkey" }).click();
  await expect(page.getByTestId("setup-stack")).toContainText("nextjs.org (Next.js) is allowed");
});

test("in Hindi the steps read in Hindi; finishing opens the PRD screen", async ({ page }) => {
  await open(page, "/setup", { theme: "dark", lang: "hi" });
  await expect(page.getByRole("heading", { name: "KDSah-HQ सेट अप करें", level: 1 })).toBeVisible();
  // Opened without ?project=: the machine's only project, so the wizard opens at the PRD.
  await expect(page).toHaveURL(/\/setup\?project=e2e-wizard-[0-9a-f]{6}$/u);
  await expect(current(page)).toContainText(fresh.toolsOk ? "आपका PRD" : "टूल", {
    timeout: 30_000,
  });
  await page.screenshot({ path: `${SHOTS}setup-dark-hi.png`, fullPage: true });
  await step(page, /आपका PRD/).click();
  const finish = page.getByRole("button", { name: "पूरा करें और PRD जोड़ें" });
  if (!fresh.toolsOk) {
    // A required tool is missing on this runner: finishing waits for it, and says so.
    await expect(finish).toBeDisabled();
    await expect(page.getByText("ऊपर के कुछ चरण अभी बाकी हैं।")).toBeVisible();
    return;
  }
  await finish.click();
  await expect(page).toHaveURL(/\/p\/e2e-wizard-[0-9a-f]{6}\/prd$/u);
  // The machine is set up now: the Lobby asks, and stays.
  const asked = lobbyAsked(page);
  await page.goto(`${fresh.url}/`);
  await asked;
  await expect(page.getByRole("heading", { name: "प्रोजेक्ट", level: 2 })).toBeVisible();
  await expect(page).toHaveURL(`${fresh.url}/`);
});

test("the test run says when HQ runs no agents for the repository", async ({ page }) => {
  await open(page, "/setup");
  await step(page, /Test run/).click();
  await expect(
    page.getByText("HQ runs no agents for this repository yet", { exact: false }),
  ).toBeVisible();
});

test("“Set up a project” starts a new repository, not the existing one", async ({ page }) => {
  await open(page, "/setup?new=1");
  await step(page, /Repository/).click();
  await expect(page.getByRole("button", { name: "Connect this folder" })).toBeVisible();
});
