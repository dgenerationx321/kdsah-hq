import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { HqError } from "@kdsah-hq/shared";
import { randomToken } from "../crypto.js";

export interface DaemonLock {
  release(): void;
}

export interface LockDeps {
  pid: number;
  now: () => Date;
  isAlive: (pid: number) => boolean;
  /** Whether a daemon answers right now (daemon.json + authenticated ping). */
  probe: () => Promise<boolean>;
  /** A live lock younger than this belongs to a daemon that is still starting. */
  startingGraceMs?: number;
}

interface LockContent {
  pid: number;
  nonce: string;
  at: string;
}

const readLock = (path: string): LockContent | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (
      typeof value === "object" &&
      value !== null &&
      "pid" in value &&
      "nonce" in value &&
      "at" in value &&
      typeof value.pid === "number" &&
      typeof value.nonce === "string" &&
      typeof value.at === "string"
    ) {
      return { pid: value.pid, nonce: value.nonce, at: value.at };
    }
  } catch {
    // unreadable or half-written: treated as stale below
  }
  return undefined;
};

const tryCreate = (path: string, content: LockContent): boolean => {
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    writeSync(fd, JSON.stringify(content));
  } finally {
    closeSync(fd);
  }
  return true;
};

const ALREADY_RUNNING = (): HqError =>
  new HqError("DAEMON_ALREADY_RUNNING", "A KDSah-HQ daemon is already running on this machine", {
    fix: "Use it (npx kdsah-hq), or stop it first: npx kdsah-hq stop",
  });

const STARTING = (): HqError =>
  new HqError("DAEMON_STARTING", "Another KDSah-HQ daemon is starting right now", {
    fix: "Wait a few seconds and run the command again.",
  });

/**
 * One daemon per machine (§1.4). The lock file is created atomically before anything binds, so two
 * simultaneous starts cannot both win, whatever ports they ask for. Stale locks (dead pid, or a
 * reused pid that does not answer after the grace period) are removed.
 */
export const acquireDaemonLock = async (path: string, deps: LockDeps): Promise<DaemonLock> => {
  const content: LockContent = {
    pid: deps.pid,
    nonce: randomToken(16),
    at: deps.now().toISOString(),
  };
  const lock: DaemonLock = {
    release: () => {
      if (readLock(path)?.nonce === content.nonce) rmSync(path, { force: true });
    },
  };
  if (tryCreate(path, content)) return lock;

  const existing = readLock(path);
  if (existing !== undefined && deps.isAlive(existing.pid)) {
    if (await deps.probe()) throw ALREADY_RUNNING();
    const age = deps.now().getTime() - Date.parse(existing.at);
    if (age < (deps.startingGraceMs ?? 30_000)) throw STARTING();
  }
  rmSync(path, { force: true });
  if (tryCreate(path, content)) return lock;
  throw STARTING();
};
