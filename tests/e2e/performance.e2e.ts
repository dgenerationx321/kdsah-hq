import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/**
 * The Phase 3 gate's performance budgets (§1.16, phase-3.md P3-14) with 20 simulated agents: a daemon of
 * its own whose project is driven by the test-only simulator (no AI, no network) at a steady event rate,
 * the real UI build in Chromium. CI GPUs are software renderers, so the office is held to a frame-rate
 * floor here; a real-GPU 60 fps check runs on the macOS workflow and by hand (docs/gates/phase-3.md).
 */

interface Fresh {
  url: string;
  token: string;
  projectId: string;
  /** Appends one Inbox item to the project; returns when it was appended (ms since epoch). */
  needsYou: (n: number) => number;
  stop: () => Promise<void>;
}

let fresh: Fresh;

test.beforeAll(async () => {
  const uiDist = fileURLToPath(new URL("../../packages/ui/dist", import.meta.url));
  const { createHarness, createSimulator } = await import("@kdsah-hq/daemon/testing");
  const h = createHarness();
  const daemon = await h.daemon(h.home(), { uiDist });
  // A set-up machine: the Lobby opens as itself.
  await h.api(daemon, "/api/setup/finish", { body: {} });
  const reg = await h.api(daemon, "/api/projects", { body: { path: await h.repo("perf") } });
  const { project } = (await reg.json()) as { project: { id: string } };
  const runtime = daemon.registry.runtime(project.id);
  // 20 agents, one lifecycle step every 50 ms (20 steps and ~30 events a second).
  const sim = createSimulator(runtime, { agents: 20, intervalMs: 50 });
  sim.start();
  fresh = {
    url: `http://localhost:${String(daemon.port)}`,
    token: daemon.browserToken,
    projectId: project.id,
    needsYou: (n) => {
      const at = Date.now();
      runtime.store.append(
        {
          type: "action.created",
          actionId: `act_perf${String(n).padStart(4, "0")}` as never,
          kind: "question",
          title: `Latency probe ${String(n)}`,
        } as never,
        { actor: "hq" },
      );
      return at;
    },
    stop: async () => {
      sim.stop();
      await h.cleanup();
    },
  };
});

test.afterAll(async () => {
  await fresh.stop();
});

test.describe.configure({ mode: "serial" });

const open = async (page: Page, path: string): Promise<void> => {
  await page.addInitScript(() => {
    localStorage.setItem("hq.theme", "dark");
    localStorage.setItem("hq.lang", "en");
  });
  await page.goto(`${fresh.url}${path}#t=${fresh.token}`);
};

test("first load of the UI is under 1.5 s (§1.16)", async ({ page }) => {
  await open(page, "/");
  await page.locator("h1").first().waitFor();
  const ms = await page.evaluate(() => performance.now());
  console.log(`first load: ${ms.toFixed(0)} ms`);
  expect(ms).toBeLessThan(1_500);
});

test("an event reaches the screen in under 100 ms (p95, §1.16) while 20 agents work", async ({
  page,
}) => {
  await open(page, `/p/${fresh.projectId}/home`);
  const counter = page.getByTestId("hud-needs-you").locator(".num");
  await expect(counter).toBeVisible();
  // The page notes when the count changes, by its own clock (the same machine's).
  await page.evaluate(() => {
    const w = window as unknown as { __seen: { n: number; at: number }[] };
    w.__seen = [];
    const el = document.querySelector('[data-testid="hud-needs-you"] .num');
    if (el === null) throw new Error("no counter");
    new MutationObserver(() => {
      w.__seen.push({ n: Number(el.textContent), at: Date.now() });
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  const base = Number(await counter.textContent());
  const latencies: number[] = [];
  for (let i = 1; i <= 20; i += 1) {
    const sent = fresh.needsYou(i);
    await expect
      .poll(() =>
        page.evaluate(
          (want) =>
            (window as unknown as { __seen: { n: number; at: number }[] }).__seen.find(
              (s) => s.n >= want,
            )?.at ?? 0,
          base + i,
        ),
      )
      .toBeGreaterThan(0);
    const shown = await page.evaluate(
      (want) =>
        (window as unknown as { __seen: { n: number; at: number }[] }).__seen.find(
          (s) => s.n >= want,
        )?.at ?? 0,
      base + i,
    );
    latencies.push(shown - sent);
    await page.waitForTimeout(150);
  }
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.floor(latencies.length * 0.95) - 1] ?? Infinity;
  console.log(`event → UI: p50 ${String(latencies[9])} ms, p95 ${String(p95)} ms`);
  expect(p95).toBeLessThan(100);
});

test("the office draws 20 working agents at a steady frame rate", async ({ page }) => {
  await open(page, `/p/${fresh.projectId}`);
  const office = page.getByTestId("office");
  await expect(office).toHaveAttribute("data-agents", "20", { timeout: 20_000 });
  await expect(office).toHaveAttribute("data-running", "true");
  // Agents move as they work: the office runs at its active rate.
  await expect(office).toHaveAttribute("data-max-fps", "60", { timeout: 10_000 });
  const samples: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    await page.waitForTimeout(500);
    samples.push(Number(await office.getAttribute("data-fps")));
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)] ?? 0;
  console.log(
    `office with 20 agents: median ${String(median)} fps (samples ${samples.join(", ")})`,
  );
  // Software GPUs on CI: a floor of 24 fps (frame time ≤ ~42 ms); 60 fps is checked on a real GPU.
  expect(median).toBeGreaterThanOrEqual(24);
});

test("the tab stays under 300 MB of memory (§1.16) after a minute of work", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, `/p/${fresh.projectId}`);
  await expect(page.getByTestId("office")).toHaveAttribute("data-agents", "20", {
    timeout: 20_000,
  });
  // Move between the office, Home and the Timeline while events stream in.
  for (const screen of ["home", "timeline", "", "team", ""]) {
    await page.goto(`${fresh.url}/p/${fresh.projectId}${screen === "" ? "" : `/${screen}`}`);
    await page.locator("h1").first().waitFor();
    await page.waitForTimeout(8_000);
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const heap = metrics.find((m) => m.name === "JSHeapTotalSize")?.value ?? Infinity;
  console.log(`tab memory (JS heap): ${(heap / 1024 / 1024).toFixed(1)} MB`);
  expect(heap).toBeLessThan(300 * 1024 * 1024);
});
