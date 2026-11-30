import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { makeTempDir } from "../storage/sqlite/test-helpers.js";
import { acquireDaemonLock, type LockDeps } from "./lock.js";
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
  ...overrides,
});

const writeLock = (path: string, at: string, pid = 200): void => {
  writeFileSync(path, JSON.stringify({ pid, nonce: "other", at }));
};

describe("daemon lock", () => {
  it("is taken when free and released only by its owner", async () => {
    const path = lockPath();
    const lock = await acquireDaemonLock(path, deps());
    expect(existsSync(path)).toBe(true);
    writeLock(path, NOW.toISOString());
    lock.release();
    expect(existsSync(path)).toBe(true);
  });

  it("reports a running daemon when the holder is alive and answers", async () => {
    const path = lockPath();
    writeLock(path, NOW.toISOString());
    await expect(
      acquireDaemonLock(path, deps({ probe: () => Promise.resolve(true) })),
    ).rejects.toMatchObject({
      code: "DAEMON_ALREADY_RUNNING",
    });
  });

  it("waits for a daemon that is still starting (alive, silent, young lock)", async () => {
    const path = lockPath();
    writeLock(path, "2026-11-30T11:59:50.000Z");
    await expect(acquireDaemonLock(path, deps())).rejects.toMatchObject({
      code: "DAEMON_STARTING",
    });
  });

  it("takes over a lock whose pid was reused by another program (alive, silent, old lock)", async () => {
    const path = lockPath();
    writeLock(path, "2026-11-30T11:00:00.000Z");
    await expect(acquireDaemonLock(path, deps())).resolves.toBeDefined();
  });

  it("takes over a lock whose process is gone, or a damaged lock file", async () => {
    const path = lockPath();
    writeLock(path, NOW.toISOString());
    await acquireDaemonLock(path, deps({ isAlive: () => false }));
    const other = lockPath();
    writeFileSync(other, "{half");
    await expect(acquireDaemonLock(other, deps())).resolves.toBeDefined();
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
