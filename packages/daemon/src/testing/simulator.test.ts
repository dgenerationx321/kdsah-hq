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
  it("a lead and 19 workers: every worker finishes two whole task lifecycles, events all accepted", async () => {
    const daemon = await h.daemon(h.home());
    const reg = await h.api(daemon, "/api/projects", { body: { path: await h.repo("sim") } });
    const id = ((await reg.json()) as RegisterProjectResult).project.id;
    const runtime = daemon.registry.runtime(id);
    const sim = createSimulator(runtime, { agents: 20 });
    const agents = runtime.engine.state("agents");
    expect(Object.keys(agents)).toHaveLength(20);
    expect(Object.values(agents).filter((a) => a.role === "lead")).toHaveLength(1);
    // Exactly: 19 workers × 12 steps × 2 lifecycles, taken by hand (no timer race).
    for (let i = 0; i < 19 * 12 * 2; i += 1) sim.step();
    const tasks = Object.values(runtime.engine.state("tasks"));
    expect(tasks).toHaveLength(38);
    expect(tasks.every((t) => t.status === "done")).toBe(true);
    expect(Object.values(runtime.engine.state("agents")).every((a) => a.status === "idle")).toBe(
      true,
    );
    sim.inboxItem(1);
    expect(Object.values(runtime.engine.state("actions"))).toHaveLength(1);
  });
});
