import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/**
 * The Phase 3 gate's performance budgets (§1.16, phase-3.md P3-14) with 20 simulated agents: a daemon of
 * its own whose project is driven by the test-only simulator (no AI, no network) at a steady event rate,
 * the real UI build in Chromium.
 *
 * CI renders with software GPUs, so there the office is held to a floor of 24 fps while it runs at its
 * active rate; the 60 fps budget itself is asserted only on a real GPU, with KDSAH_PERF_REAL_GPU=1
 * (docs/gates/phase-3.md).
 */

interface Fresh {
  url: string;
  token: string;
  projectId: string;
  inboxItem: (n: number) => void;
  simulatorError: () => Error | undefined;
  stop: () => Promise<void>;
}

let fresh: Fresh | undefined;
const env = (): Fresh => {
  if (fresh === undefined) throw new Error("the performance daemon did not start");
  return fresh;
};

test.beforeAll(async () => {
  const uiDist = fileURLToPath(new URL("../../packages/ui/dist", import.meta.url));
  const { createHarness, createSimulator } = await import("@kdsah-hq/daemon/testing");
  const h = createHarness();
  const daemon = await h.daemon(h.home(), { uiDist });
  // A set-up machine: the Lobby opens as itself.
  await h.api(daemon, "/api/setup/finish", { body: {} });
  const reg = await h.api(daemon, "/api/projects", { body: { path: await h.repo("perf") } });
  const { project } = (await reg.json()) as { project: { id: string } };
  // A lead and 19 workers, one lifecycle step every 50 ms (about 30 events a second).
  const sim = createSimulator(daemon.registry.runtime(project.id), { agents: 20, intervalMs: 50 });
  sim.start();
  fresh = {
    url: `http://localhost:${String(daemon.port)}`,
    token: daemon.browserToken,
    projectId: project.id,
    inboxItem: (n) => {
      sim.inboxItem(n);
    },
    simulatorError: () => sim.error(),
    stop: async () => {
      sim.stop();
      await h.cleanup();
    },
  };
});

test.afterAll(async () => {
  await fresh?.stop();
});

test.afterEach(() => {
  // Every measurement ran against a live stream: the simulator never stopped on a refused event.
  expect(env().simulatorError()).toBeUndefined();
});

test.describe.configure({ mode: "serial" });

const prefs = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    localStorage.setItem("hq.theme", "dark");
    localStorage.setItem("hq.lang", "en");
  });
};

/** Navigates inside the page (no reload), as the app's own links do. */
const goInApp = async (page: Page, path: string): Promise<void> => {
  await page.evaluate((p) => {
    window.history.pushState(null, "", p);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
};

test("first load is under 1.5 s (§1.16): the Lobby with its projects, and a project's Home", async ({
  page,
}) => {
  const { url, token, projectId } = env();
  await prefs(page);
  await page.goto(`${url}/#t=${token}`);
  // Loaded means the real page with its data: the Lobby's heading and the project's line.
  await page.locator("[data-page-heading]").first().waitFor();
  await page.getByTestId("lobby-row").first().waitFor();
  const lobby = await page.evaluate(() => performance.now());
  const project = await page.context().newPage();
  await project.goto(`${url}/p/${projectId}/home#t=${token}`);
  // A project's dashboard with its live figures (the snapshot loaded).
  await project.getByTestId("hud-needs-you").waitFor();
  await project.locator("[data-page-heading]").first().waitFor();
  const home = await project.evaluate(() => performance.now());
  console.log(`first load: Lobby ${lobby.toFixed(0)} ms, project Home ${home.toFixed(0)} ms`);
  expect(lobby).toBeLessThan(1_500);
  expect(home).toBeLessThan(1_500);
});

test("an event reaches the screen in under 100 ms (p95 of 60, §1.16) while 20 agents work", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { url, token, projectId, inboxItem } = env();
  await prefs(page);
  await page.goto(`${url}/p/${projectId}/home#t=${token}`);
  const counter = page.getByTestId("hud-needs-you").locator(".num");
  await expect(counter).toBeVisible();
  // The page notes when the count changes — at the next frame, when it is on screen — by the machine's
  // clock (the daemon runs on the same machine).
  await page.evaluate(() => {
    const w = window as unknown as { __seen: { n: number; at: number }[] };
    w.__seen = [];
    const el = document.querySelector('[data-testid="hud-needs-you"] .num');
    if (el === null) throw new Error("no counter");
    new MutationObserver(() => {
      const n = Number(el.textContent);
      requestAnimationFrame(() => {
        w.__seen.push({ n, at: performance.timeOrigin + performance.now() });
      });
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  const shownAt = (want: number) =>
    page.evaluate(
      (n) =>
        (window as unknown as { __seen: { n: number; at: number }[] }).__seen.find((s) => s.n >= n)
          ?.at ?? 0,
      want,
    );
  const base = Number(await counter.textContent());
  const latencies: number[] = [];
  for (let i = 1; i <= 60; i += 1) {
    const sent = performance.timeOrigin + performance.now();
    inboxItem(i);
    await expect.poll(() => shownAt(base + i)).toBeGreaterThan(0);
    latencies.push((await shownAt(base + i)) - sent);
    await page.waitForTimeout(100);
  }
  latencies.sort((a, b) => a - b);
  const pick = (q: number) => latencies[Math.ceil(q * latencies.length) - 1] ?? Infinity;
  console.log(
    `event → UI (60 samples): p50 ${pick(0.5).toFixed(0)} ms, p95 ${pick(0.95).toFixed(0)} ms, max ${pick(1).toFixed(0)} ms`,
  );
  expect(pick(0.95)).toBeLessThan(100);
});

test("the office draws 20 agents at its active rate while they work", async ({ page }) => {
  const { url, token, projectId } = env();
  await prefs(page);
  // What the run had to draw with (logged, so a slow CI run can be told from a slower office): the
  // WebGL renderer, draw calls and texture uploads, and the page's own frame rate.
  await page.addInitScript(() => {
    const w = window as unknown as { __hqDraws: number; __hqUploads: number; __hqRaf: number };
    w.__hqDraws = 0;
    w.__hqUploads = 0;
    w.__hqRaf = 0;
    const count = (proto: object, names: string[], bump: () => void): void => {
      const p = proto as Record<string, unknown>;
      for (const name of names) {
        const orig = p[name];
        if (typeof orig !== "function") continue;
        p[name] = function (this: unknown, ...args: unknown[]) {
          bump();
          return (orig as (...a: unknown[]) => unknown).apply(this, args);
        };
      }
    };
    for (const C of [WebGL2RenderingContext, WebGLRenderingContext]) {
      count(C.prototype, ["drawElements", "drawArrays"], () => (w.__hqDraws += 1));
      count(C.prototype, ["texImage2D", "texSubImage2D"], () => (w.__hqUploads += 1));
    }
    const raf = (): void => {
      w.__hqRaf += 1;
      requestAnimationFrame(raf);
    };
    requestAnimationFrame(raf);
  });
  await page.goto(`${url}/p/${projectId}#t=${token}`);
  const office = page.getByTestId("office");
  await expect(office).toHaveAttribute("data-agents", "20", { timeout: 20_000 });
  await expect(office).toHaveAttribute("data-running", "true");
  // Samples taken while the office runs at its active rate (the lead walks to hand tasks over, agents go
  // to the lounge on a rate limit and back); its counter covers the last second, so read once a second.
  const samples: number[] = [];
  for (let i = 0; i < 20 && samples.length < 6; i += 1) {
    await page.waitForTimeout(1_000);
    const { fps, max } = await office.evaluate((el) => ({
      fps: Number((el as HTMLElement).dataset.fps),
      max: Number((el as HTMLElement).dataset.maxFps),
    }));
    if (max === 60) samples.push(fps);
  }
  const read = () =>
    page.evaluate(() => {
      const w = window as unknown as { __hqDraws: number; __hqUploads: number; __hqRaf: number };
      return { draws: w.__hqDraws, uploads: w.__hqUploads, raf: w.__hqRaf };
    });
  const r0 = await read();
  await page.waitForTimeout(2_000);
  const r1 = await read();
  const renderer = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    return info === undefined || info === null || gl === null
      ? "unknown"
      : String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  });
  console.log(
    `office draw (2 s): ${String(r1.draws - r0.draws)} draw calls, ${String(r1.uploads - r0.uploads)} uploads, page ${String((r1.raf - r0.raf) / 2)} fps, resolution ${String(await office.getAttribute("data-resolution"))}; renderer ${renderer}`,
  );
  expect(samples.length, "the office never ran at its active rate").toBeGreaterThanOrEqual(6);
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)] ?? 0;
  console.log(
    `office with 20 agents (active): median ${String(median)} fps (${samples.join(", ")})`,
  );
  // A real GPU meets the budget; a software GPU (CI) only shows the office keeps going.
  expect(median).toBeGreaterThanOrEqual(process.env.KDSAH_PERF_REAL_GPU === "1" ? 55 : 24);
});

test("the tab stays under 300 MB (§1.16) through a minute of work across screens", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const { url, token, projectId } = env();
  await prefs(page);
  await page.goto(`${url}/p/${projectId}#t=${token}`);
  await expect(page.getByTestId("office")).toHaveAttribute("data-agents", "20", {
    timeout: 20_000,
  });
  // One document for the whole minute: the store, the stream and every screen live on.
  const base = `/p/${projectId}`;
  for (const screen of ["/home", "/timeline", "", "/team", "/plan", "", "/inbox", ""]) {
    await goInApp(page, `${base}${screen}`);
    await page.locator("[data-page-heading]").first().waitFor();
    await page.waitForTimeout(7_500);
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const metric = (name: string) => metrics.find((m) => m.name === name)?.value ?? Infinity;
  const heap = metric("JSHeapTotalSize");
  const nodes = metric("Nodes");
  console.log(
    `tab after a minute: JS heap ${(heap / 1024 / 1024).toFixed(1)} MB, ${String(nodes)} DOM nodes`,
  );
  expect(heap).toBeLessThan(300 * 1024 * 1024);
  // No runaway DOM (a leak across screens shows here first).
  expect(nodes).toBeLessThan(50_000);
});
