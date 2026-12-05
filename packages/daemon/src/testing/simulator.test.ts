import { afterEach, describe, expect, it } from "vitest";
import type { RegisterProjectResult } from "@kdsah-hq/shared";
import { createHarness } from "./harness.js";
import { createSimulator } from "./simulator.js";

/** The gate simulator appends only events HQ's projections accept (phase-3.md P3-14). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

describe("simulator", () => {
  it("drives 20 agents through whole task lifecycles with events the projections accept", async () => {
    const daemon = await h.daemon(h.home());
    const reg = await h.api(daemon, "/api/projects", { body: { path: await h.repo("sim") } });
    const id = ((await reg.json()) as RegisterProjectResult).project.id;
    const runtime = daemon.registry.runtime(id);
    const sim = createSimulator(runtime, { agents: 20, intervalMs: 1 });
    expect(Object.keys(runtime.engine.state("agents"))).toHaveLength(20);
    sim.start();
    // Each agent finishes two tasks: 20 agents × 10 steps × 2.
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (sim.steps() >= 400) {
          clearInterval(check);
          resolve();
        }
      }, 10);
    });
    sim.stop();
    const tasks = Object.values(runtime.engine.state("tasks"));
    expect(tasks.filter((t) => t.status === "done").length).toBeGreaterThanOrEqual(40);
    expect(Object.values(runtime.engine.state("agents")).every((a) => a.status === "idle")).toBe(
      true,
    );
  });
});
