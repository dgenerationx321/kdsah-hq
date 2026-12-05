import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { RegisterProjectResult } from "@kdsah-hq/shared";
import { createHarness } from "../testing/harness.js";

/**
 * §1.16 "Daemon idle CPU: near zero between events" (phase-3.md P3-14): a daemon with a project and a
 * browser connected over the WebSocket uses almost no CPU while nothing happens. Vitest runs each test
 * file in its own process, so this process's CPU time is the daemon's (plus the idle test runner).
 */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("daemon idle CPU", () => {
  it("stays near zero between events (under 3 % of one core over 5 s)", async () => {
    const daemon = await h.daemon(h.home());
    const reg = await h.api(daemon, "/api/projects", { body: { path: await h.repo("idle") } });
    const id = ((await reg.json()) as RegisterProjectResult).project.id;
    const socket = new WebSocket(`ws://127.0.0.1:${String(daemon.port)}/ws?project=${id}`, [
      "kdsah-hq.v1",
      `bearer.${daemon.browserToken}`,
    ]);
    h.defer(() => {
      socket.close();
    });
    await new Promise((done) => socket.on("open", done));
    socket.send(JSON.stringify({ t: "resume-from", eventId: 0 }));
    // Let start-up work settle (snapshots, the first WebSocket messages, timers' first runs).
    await sleep(2_000);
    const before = process.cpuUsage();
    const started = performance.now();
    await sleep(5_000);
    const used = process.cpuUsage(before);
    const wallMs = performance.now() - started;
    const share = (used.user + used.system) / 1000 / wallMs;
    console.log(
      `daemon idle CPU: ${(share * 100).toFixed(2)} % of one core over ${wallMs.toFixed(0)} ms`,
    );
    expect(share).toBeLessThan(0.03);
  }, 30_000);
});
