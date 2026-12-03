import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests of the web UI against a real daemon serving the real build (P3-02 part B, ADR 0046):
 * screenshots in both themes and both languages, CSP violations, keyboard focus. CI keeps the
 * screenshots as artifacts; `pnpm build` must have run first.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.e2e.ts",
  globalSetup: "./global-setup.ts",
  outputDir: "../../test-results",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: process.env.CI !== undefined,
  // Nothing here should take long; a hung daemon fails the run instead of holding a runner.
  globalTimeout: 10 * 60_000,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 900 },
  },
  projects: [{ name: "chromium" }],
});
