import { execFile } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RegisterProjectResult } from "@kdsah-hq/shared";
import { openProjectRuntime } from "../projects/runtime.js";
import { createHarness } from "./harness.js";

/** The gate-run tool (P1-16): seeds the real-account run's agent and task, and prints the evidence. */

const TOOL = join(import.meta.dirname, "..", "..", "dist", "testing", "gate-run.js");

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const run = (root: string, args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((done) => {
    execFile(
      process.execPath,
      [TOOL, ...args],
      { env: { ...process.env, KDSAH_HQ_HOME: root }, timeout: 30_000, windowsHide: true },
      (error, out, err) => {
        done({ code: error === null ? 0 : Number(error.code ?? 1), out, err });
      },
    );
  });

describe("gate-run tool (test-only)", () => {
  it("seeds an agent and its task while the daemon is stopped, refuses while it runs, and prints evidence", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    const { project } = (await (
      await h.api(daemon, "/api/projects", { body: { path: await h.repo("shop") } })
    ).json()) as RegisterProjectResult;
    const seed = [
      "seed",
      "--project",
      project.id,
      "--agent",
      "ravi",
      "--cli",
      "codex",
      "--sandbox",
      "lite",
    ];
    const refused = await run(home.root, seed);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/Stop the daemon first/u);
    await daemon.stop();

    const seeded = await run(home.root, seed);
    expect(seeded.err).toBe("");
    expect(seeded.out).toMatch(/Seeded ravi \(codex, lite\) with M1-T01/u);
    const runtime = openProjectRuntime({
      home,
      projectId: project.id,
      clock: { now: () => new Date() },
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
        child: function () {
          return this;
        },
      },
    });
    try {
      expect(runtime.engine.state("agents").ravi).toMatchObject({
        cli: "codex",
        sandboxMode: "lite",
      });
      expect(runtime.engine.state("tasks")["M1-T01"]).toMatchObject({
        assignee: "ravi",
        branch: "ravi/M1-T01-gate-run",
        files: ["src/hello.txt"],
      });
    } finally {
      runtime.close();
    }
    const evidence = await run(home.root, ["evidence", "--project", project.id]);
    expect(JSON.parse(evidence.out)).toMatchObject({
      projectId: project.id,
      agents: [{ id: "ravi", cli: "codex", sandboxMode: "lite" }],
      tasks: [{ id: "M1-T01", assignee: "ravi" }],
    });
    // An agent left offline by a failed start comes back as a restart cut short.
    const revive = ["revive", "--project", project.id, "--agent", "ravi"];
    expect((await run(home.root, revive)).err).toMatch(/provisioning, not offline/u);
    const offline = openProjectRuntime({
      home,
      projectId: project.id,
      clock: { now: () => new Date() },
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
        child: function () {
          return this;
        },
      },
    });
    offline.store.append(
      { type: "agent.state", agentId: "ravi" as never, status: "offline" },
      { actor: "hq" },
    );
    offline.close();
    const revived = await run(home.root, revive);
    expect(revived.out).toMatch(/ravi will be started/u);
    expect(
      JSON.parse((await run(home.root, ["evidence", "--project", project.id])).out),
    ).toMatchObject({
      agents: [{ id: "ravi", status: "provisioning" }],
    });
    expect((await run(home.root, ["seed", "--project", "nope-000000"])).err).toMatch(
      /registered project/u,
    );
  });
});
