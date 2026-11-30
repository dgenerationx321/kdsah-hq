import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveHome, type HqHome } from "@kdsah-hq/daemon";
import { HqError } from "@kdsah-hq/shared";
import { parseCli, UsageError } from "./args.js";
import { startDaemonProcess } from "./daemon.js";
import type { CliIo } from "./io.js";
import { runCli } from "./main.js";

/** Regression tests for the independent review of PR #9. */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const tempHome = (): HqHome => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "kdsah-hq-cli-unit-")));
  dirs.push(dir);
  return resolveHome({ KDSAH_HQ_HOME: dir });
};

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  const value: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive: false,
    ask: () => Promise.resolve(""),
  };
  return { value, out, err };
};

describe("usage errors", () => {
  it("are HqErrors with a fix", () => {
    try {
      parseCli(["frobnicate"]);
      throw new Error("expected a usage error");
    } catch (error) {
      expect(error).toBeInstanceOf(UsageError);
      expect(error).toBeInstanceOf(HqError);
      expect((error as HqError).fix).toMatch(/--help/);
    }
  });

  it.each([
    ["stop", "--port", "9000"],
    ["list", "--existing"],
    ["doctor", "--new"],
  ])("refuse open-only flags on other commands: %j", (...argv) => {
    expect(() => parseCli(argv)).toThrow(/only apply when opening a project/);
  });
});

describe("a daemon that is alive but not answering", () => {
  it("is reported by stop, list and pause instead of 'no daemon running'", async () => {
    const home = tempHome();
    mkdirSync(home.root, { recursive: true });
    // This test process is alive, but nothing listens on port 1.
    writeFileSync(
      home.daemonJson,
      JSON.stringify({
        version: 1,
        pid: process.pid,
        port: 1,
        startedAt: "2026-12-01T00:00:00.000Z",
        cliVersion: "0.0.0",
        localToken: "x".repeat(43),
      }),
    );
    for (const argv of [["stop"], ["list"], ["pause", "x"]]) {
      const t = io();
      const code = await runCli(argv, { io: t.value, home, cwd: home.root, cliVersion: "0.0.0" });
      expect(code, argv.join(" ")).toBe(1);
      expect(t.err.join("\n")).toMatch(/running but not answering/);
    }
  });
});

describe("starting the daemon", () => {
  it("gives up after the timeout, ends the stuck process, and lets the CLI exit", async () => {
    const home = tempHome();
    const stuck = join(home.root, "stuck.mjs");
    mkdirSync(home.root, { recursive: true });
    writeFileSync(stuck, "setInterval(() => {}, 1000);\n");
    const t = io();
    const started = Date.now();
    const error: unknown = await startDaemonProcess(
      { home, io: t.value, cliVersion: "0.0.0", entry: stuck, startTimeoutMs: 500 },
      0,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HqError);
    expect((error as HqError).code).toBe("DAEMON_UNRESPONSIVE");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("shows the daemon's own start error, read from its stderr log", async () => {
    const home = tempHome();
    const failing = join(home.root, "failing.mjs");
    mkdirSync(home.root, { recursive: true });
    writeFileSync(
      failing,
      'process.stderr.write("Port 7420 is already used by another program\\nFix: npx kdsah-hq --port 8420\\n"); process.exit(1);\n',
    );
    const error: unknown = await startDaemonProcess(
      { home, io: io().value, cliVersion: "0.0.0", entry: failing },
      0,
    ).catch((e: unknown) => e);
    expect((error as HqError).message).toBe("Port 7420 is already used by another program");
    expect((error as HqError).fix).toBe("npx kdsah-hq --port 8420");
  });

  it("leaves no pipe to the daemon: its stderr goes to a file", async () => {
    const home = tempHome();
    const quiet = join(home.root, "quiet.mjs");
    mkdirSync(home.root, { recursive: true });
    // Writes to stderr after a while and exits 0 only if that write did not fail.
    writeFileSync(
      quiet,
      'setTimeout(() => { process.stderr.write("late warning\\n", (e) => process.exit(e ? 2 : 0)); }, 300);\n',
    );
    const error: unknown = await startDaemonProcess(
      { home, io: io().value, cliVersion: "0.0.0", entry: quiet, startTimeoutMs: 5_000 },
      0,
    ).catch((e: unknown) => e);
    // It never became a daemon, so the start fails; what matters is that the late write succeeded.
    expect((error as HqError).message).toContain("late warning");
  });
});
