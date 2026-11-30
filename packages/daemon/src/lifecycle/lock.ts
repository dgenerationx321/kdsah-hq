import { linkSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { HqError } from "@kdsah-hq/shared";
import { randomToken } from "../crypto.js";

export interface DaemonLock {
  /** Whether the lock file still holds this start's nonce (nobody took it over). */
  isHeld(): boolean;
  release(): void;
}

export interface LockDeps {
  pid: number;
  now: () => Date;
  isAlive: (pid: number) => boolean;
  /** Whether a daemon answers right now (daemon.json + authenticated ping). */
  probe: () => Promise<boolean>;
  /** The pid named in daemon.json, if any. */
  advertisedPid: () => number | undefined;
  /** A lock younger than this belongs to a daemon that may still be starting. */
  startingGraceMs?: number;
}

export interface LockContent {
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
    // missing, unreadable or damaged
  }
  return undefined;
};

const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

/**
 * Creates the lock with its content already in place: write a temp file, then hard-link it to the
 * lock path. `link` fails if the path exists, so creation is atomic and the lock is never seen
 * empty. Filesystems without hard links fall back to an exclusive create.
 */
const createAtomically = (path: string, content: LockContent): boolean => {
  const temp = `${path}.${content.nonce}.tmp`;
  writeFileSync(temp, JSON.stringify(content), { mode: 0o600 });
  try {
    linkSync(temp, path);
    return true;
  } catch (error) {
    if (code(error) === "EEXIST") return false;
    if (!["EPERM", "ENOTSUP", "EXDEV", "ENOSYS"].includes(code(error) ?? "")) throw error;
    try {
      writeFileSync(path, JSON.stringify(content), { flag: "wx", mode: 0o600 });
      return true;
    } catch (fallbackError) {
      if (code(fallbackError) === "EEXIST") return false;
      throw fallbackError;
    }
  } finally {
    rmSync(temp, { force: true });
  }
};

/**
 * Replaces a stale lock without the check-then-delete race: rename it aside (atomic, only one
 * starter can move a given file), confirm it is the stale lock that was inspected, and only then
 * create ours. If a live lock was moved by mistake it is put back.
 */
export const takeOverStaleLock = (
  path: string,
  staleNonce: string | undefined,
  content: LockContent,
): boolean => {
  const aside = `${path}.${content.nonce}.stale`;
  try {
    renameSync(path, aside);
  } catch (error) {
    if (code(error) !== "ENOENT") throw error;
    return createAtomically(path, content);
  }
  const moved = readLock(aside);
  if (moved?.nonce !== staleNonce) {
    try {
      linkSync(aside, path);
    } catch {
      // someone created a new lock meanwhile; theirs stands
    }
    rmSync(aside, { force: true });
    return false;
  }
  rmSync(aside, { force: true });
  return createAtomically(path, content);
};

const lockAgeMs = (path: string, content: LockContent | undefined, now: Date): number => {
  if (content !== undefined) return now.getTime() - Date.parse(content.at);
  try {
    return now.getTime() - statSync(path).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

const ALREADY_RUNNING = (): HqError =>
  new HqError("DAEMON_ALREADY_RUNNING", "A KDSah-HQ daemon is already running on this machine", {
    fix: "Use it (npx kdsah-hq), or stop it first: npx kdsah-hq stop",
  });

const STARTING = (): HqError =>
  new HqError("DAEMON_STARTING", "Another KDSah-HQ daemon is starting right now", {
    fix: "Wait a few seconds and run the command again.",
  });

const UNRESPONSIVE = (pid: number): HqError =>
  new HqError(
    "DAEMON_UNRESPONSIVE",
    `A KDSah-HQ daemon (pid ${String(pid)}) is running but not answering`,
    {
      fix: `Wait a moment and retry. If it stays stuck, end process ${String(pid)} and start again.`,
    },
  );

/**
 * One daemon per machine (§1.4, ADR 0004). A live daemon is never taken over: if it answers it is
 * "already running", if it is advertised in daemon.json but silent it is "unresponsive", and a young
 * lock is "starting". Only a lock whose pid is dead, or whose pid is alive but neither advertised
 * nor young (the pid was reused by another program after a crash), is replaced.
 */
export const acquireDaemonLock = async (path: string, deps: LockDeps): Promise<DaemonLock> => {
  const content: LockContent = {
    pid: deps.pid,
    nonce: randomToken(16),
    at: deps.now().toISOString(),
  };
  const lock: DaemonLock = {
    isHeld: () => readLock(path)?.nonce === content.nonce,
    release: () => {
      if (lock.isHeld()) rmSync(path, { force: true });
    },
  };
  if (createAtomically(path, content)) return lock;

  const existing = readLock(path);
  const age = lockAgeMs(path, existing, deps.now());
  const grace = deps.startingGraceMs ?? 30_000;
  if (existing === undefined) {
    if (age < grace) throw STARTING();
  } else if (deps.isAlive(existing.pid)) {
    if (await deps.probe()) throw ALREADY_RUNNING();
    if (deps.advertisedPid() === existing.pid) throw UNRESPONSIVE(existing.pid);
    if (age < grace) throw STARTING();
  }
  if (takeOverStaleLock(path, existing?.nonce, content)) return lock;
  throw STARTING();
};
