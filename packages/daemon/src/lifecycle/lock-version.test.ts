import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { makeTempDir } from "../storage/sqlite/test-helpers.js";
import { acquireDaemonLock, takeOverStaleLock, type LockDeps } from "./lock.js";
import { parsePort } from "./port.js";
import { checkDaemonVersion, compareVersions } from "./version.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const step of cleanups.splice(0)) step();
});

const lockPath = (): string => {
  const temp = makeTempDir();
  cleanups.push(temp.cleanup);
  return join(temp.dir, "daemon.lock");
};

const NOW = new Date("2026-11-30T12:00:00.000Z");
const deps = (overrides: Partial<LockDeps> = {}): LockDeps => ({
  pid: 100,
  now: () => NOW,
  isAlive: () => true,
  probe: () => Promise.resolve(false),
  advertisedPid: () => undefined,
  ...overrides,
});

const writeLock = (path: string, at: string, pid = 200): void => {
  writeFileSync(path, JSON.stringify({ pid, nonce: "other", at }));
};

describe("daemon lock", () => {
  it("is taken when free, never empty on disk, and released only by its owner", async () => {
    const path = lockPath();
    const lock = await acquireDaemonLock(path, deps());
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ pid: 100 });
    expect(lock.isHeld()).toBe(true);
    writeLock(path, NOW.toISOString());
    expect(lock.isHeld()).toBe(false);
    lock.release();
    expect(existsSync(path)).toBe(true);
  });

  it("reports a running daemon when the holder is alive and answers", async () => {
    const path = lockPath();
    writeLock(path, NOW.toISOString());
    await expect(
      acquireDaemonLock(path, deps({ probe: () => Promise.resolve(true) })),
    ).rejects.toMatchObject({ code: "DAEMON_ALREADY_RUNNING" });
  });

  it("never takes over a live daemon that is advertised but slow to answer, however old", async () => {
    const path = lockPath();
    writeLock(path, "2026-11-30T09:00:00.000Z");
    await expect(acquireDaemonLock(path, deps({ advertisedPid: () => 200 }))).rejects.toMatchObject(
      {
        code: "DAEMON_UNRESPONSIVE",
      },
    );
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ nonce: "other" });
  });

  it("waits for a daemon that is still starting (alive, silent, young lock)", async () => {
    const path = lockPath();
    writeLock(path, "2026-11-30T11:59:50.000Z");
    await expect(acquireDaemonLock(path, deps())).rejects.toMatchObject({
      code: "DAEMON_STARTING",
    });
  });

  it("takes over a lock whose pid was reused by another program (alive, silent, old, not advertised)", async () => {
    const path = lockPath();
    writeLock(path, "2026-11-30T11:00:00.000Z");
    const lock = await acquireDaemonLock(path, deps());
    expect(lock.isHeld()).toBe(true);
  });

  it("takes over a lock whose process is gone", async () => {
    const path = lockPath();
    writeLock(path, NOW.toISOString());
    expect((await acquireDaemonLock(path, deps({ isAlive: () => false }))).isHeld()).toBe(true);
  });

  it("treats a damaged lock as starting while it is young, and stale once it is old", async () => {
    const path = lockPath();
    writeFileSync(path, "");
    await expect(acquireDaemonLock(path, deps({ now: () => new Date() }))).rejects.toMatchObject({
      code: "DAEMON_STARTING",
    });
    const old = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(path, old, old);
    expect((await acquireDaemonLock(path, deps({ now: () => new Date() }))).isHeld()).toBe(true);
  });

  it("does not steal a live lock that replaced the stale one it inspected", () => {
    const path = lockPath();
    writeFileSync(path, JSON.stringify({ pid: 300, nonce: "live", at: NOW.toISOString() }));
    const took = takeOverStaleLock(path, "stale-nonce-read-earlier", {
      pid: 100,
      nonce: "mine",
      at: NOW.toISOString(),
    });
    expect(took).toBe(false);
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ nonce: "live" });
  });
});

describe("versions", () => {
  it("compare numerically and ignore pre-release tags", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBe(0);
    expect(compareVersions("0.2.0", "0.10.0")).toBeLessThan(0);
  });

  it("ask for a restart only when the CLI is newer than the daemon", () => {
    expect(() => {
      checkDaemonVersion("0.1.0", "0.1.0");
    }).not.toThrow();
    expect(() => {
      checkDaemonVersion("0.2.0", "0.1.0");
    }).not.toThrow();
    try {
      checkDaemonVersion("0.1.0", "0.2.0");
      throw new Error("expected DAEMON_OUTDATED");
    } catch (error) {
      expect(error).toBeInstanceOf(HqError);
      expect((error as HqError).code).toBe("DAEMON_OUTDATED");
      expect((error as HqError).fix).toMatch(/kdsah-hq stop/);
    }
  });
});

describe("--port", () => {
  it("accepts whole numbers 0–65535 and defaults to 7420", () => {
    expect(parsePort(undefined)).toBe(7420);
    expect(parsePort("8420")).toBe(8420);
    expect(parsePort("0")).toBe(0);
  });

  it.each(["74x0", "abc", "-1", "65536", "80.5", ""])("refuses %s with a fix", (raw) => {
    expect(() => parsePort(raw)).toThrow(/--port must be a number from 0 to 65535/);
  });
});
