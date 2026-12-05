import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createHarness } from "../testing/harness.js";
import { createPhase2World } from "../testing/phase2-world.js";

/**
 * §1.16 "Daemon idle CPU: near zero between events" (phase-3.md P3-14): a daemon that runs a project's
 * agents — its supervisor's scheduler, PR poller and checks at the production intervals — with a browser
 * connected over the WebSocket, uses almost no CPU while nothing happens. Vitest runs each test file in
 * its own process, so this process's CPU time is the daemon's (plus the idle test runner).
 */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("daemon idle CPU", () => {
  it("stays near zero between events (under 3 % of one core over 20 s)", async () => {
    // A wired project with no agent to run yet: everything that ticks, nothing that works — at the
    // production intervals (the real wiring polls PRs every 10 s; the scheduler runs every 5 s).
    const w = await createPhase2World(
      h,
      {},
      { hireLead: false, pollMs: 10_000, scheduleMs: 5_000 },
    );
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(w.daemon.port)}/ws?project=${w.projectId}`,
      ["kdsah-hq.v1", `bearer.${w.daemon.browserToken}`],
    );
    h.defer(() => {
      socket.close();
    });
    await new Promise((done) => socket.on("open", done));
    socket.send(JSON.stringify({ t: "resume-from", eventId: 0 }));
    expect(w.daemon.supervisor?.isWired(w.projectId)).toBe(true);
    // Let start-up work settle (recovery, snapshots, the first WebSocket messages, first timer runs).
    await sleep(3_000);
    const before = process.cpuUsage();
    const started = performance.now();
    await sleep(20_000);
    const used = process.cpuUsage(before);
    const wallMs = performance.now() - started;
    const share = (used.user + used.system) / 1000 / wallMs;
    console.log(
      `daemon idle CPU: ${(share * 100).toFixed(2)} % of one core over ${wallMs.toFixed(0)} ms`,
    );
    // Measured on Windows: ~0.7 % for a daemon without agents, ~1.6 % wired (both with the idle test
    // runner, and the test-only provider runs git on each poll; the real ones use HTTP with ETags).
    expect(share).toBeLessThan(0.03);
  }, 60_000);
});
