import { randomBytes } from "node:crypto";
import {
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { HqError, hqErrorFromZod } from "@kdsah-hq/shared";

/** Same rule as the provider's branch check, so a hand-edited store cannot inject git options. */
export const BRANCH_PATTERN = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/;

const Sha = z.string().regex(/^[0-9a-f]{40}$/);

const StoredPrSchema = z.strictObject({
  number: z.number().int().positive(),
  branch: z.string().regex(BRANCH_PATTERN),
  title: z.string().min(1),
  body: z.string(),
  state: z.enum(["open", "merged", "closed"]),
  headSha: Sha,
  mergeSha: Sha.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type StoredPr = z.infer<typeof StoredPrSchema>;

const StoreSchema = z.strictObject({
  version: z.literal(1),
  next: z.number().int().positive(),
  prs: z.array(StoredPrSchema),
});
export type PrStore = z.infer<typeof StoreSchema>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const errno = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

/**
 * A lock untouched for this long belongs to a crashed process: live holders refresh it every
 * heartbeat, so a live lock is never this old unless five beats in a row were missed.
 */
const STALE_MS = 10_000;
const HEARTBEAT_MS = 2_000;
/**
 * How long a waiter waits beyond the stale threshold. Waiting must outlast it: a process that crashed
 * while holding the lock (a hard-killed daemon mid-poll) leaves a fresh lock, and the next process must
 * be able to take it over rather than give up first.
 */
const WAIT_BEYOND_STALE_MS = 5_000;

const storeError = (message: string, cause: unknown): HqError =>
  new HqError("STORAGE_FAILED", message, {
    cause,
    fix: "Check the bare repository folder's permissions.",
  });

/**
 * Pull requests of a local bare repo, kept next to it in `kdsah-prs.json`. Different processes use
 * it (the fake agent opens PRs, the daemon lists and merges them), so every change holds a lock:
 * - the lock file carries a random token; only its owner removes it;
 * - the owner refreshes it while working, so a long merge is never mistaken for a crash;
 * - a stale lock is taken over by renaming it aside and checking it is the one that was inspected,
 *   so two waiters cannot both remove locks and both write;
 * - only a missing store file reads as empty; any other read failure is an error, never a reset.
 */
export const createPrStore = (
  bare: string,
  /** Tests shorten the stale threshold; the heartbeat stays well inside it. */
  timing: { staleMs?: number } = {},
) => {
  const staleMs = timing.staleMs ?? STALE_MS;
  const heartbeatMs = Math.min(HEARTBEAT_MS, Math.max(10, Math.floor(staleMs / 5)));
  const file = join(bare, "kdsah-prs.json");
  const lock = join(bare, "kdsah-prs.lock");

  const read = (): PrStore => {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if (errno(error) === "ENOENT") return { version: 1, next: 1, prs: [] };
      throw storeError(`Could not read ${file}`, error);
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (cause) {
      throw new HqError("CONFIG_INVALID", `${file} is not valid JSON`, { cause });
    }
    const parsed = StoreSchema.safeParse(value);
    if (!parsed.success)
      throw hqErrorFromZod("CONFIG_INVALID", `${file} is not valid`, parsed.error);
    return parsed.data;
  };

  const write = (store: PrStore): void => {
    const parsed = StoreSchema.safeParse(store);
    if (!parsed.success)
      throw hqErrorFromZod("INTERNAL", "Refusing to write an invalid PR store", parsed.error);
    const temp = `${file}.${String(process.pid)}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(parsed.data, null, 2)}\n`);
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw storeError(`Could not write ${file}`, error);
    }
  };

  const tokenIn = (path: string): string | undefined => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };

  /** Atomically creates the lock with our token already inside (temp file + hard link). */
  const tryCreate = (token: string): boolean => {
    const temp = `${lock}.${token}.tmp`;
    writeFileSync(temp, token);
    try {
      linkSync(temp, lock);
      return true;
    } catch (error) {
      if (errno(error) === "EEXIST") return false;
      if (!["EPERM", "ENOTSUP", "EXDEV", "ENOSYS"].includes(errno(error) ?? "")) throw error;
      try {
        writeFileSync(lock, token, { flag: "wx" });
        return true;
      } catch (fallback) {
        if (errno(fallback) === "EEXIST") return false;
        throw fallback;
      }
    } finally {
      rmSync(temp, { force: true });
    }
  };

  /** Removes a stale lock only if it is still the one that was inspected (`staleToken`). */
  const takeOverStale = (staleToken: string | undefined, token: string): void => {
    const aside = `${lock}.${token}.stale`;
    try {
      renameSync(lock, aside);
    } catch {
      return; // already gone
    }
    if (tokenIn(aside) !== staleToken) {
      try {
        linkSync(aside, lock); // we moved a live lock: put it back
      } catch {
        // someone created a new lock meanwhile; theirs stands
      }
    }
    rmSync(aside, { force: true });
  };

  const acquire = async (token: string): Promise<void> => {
    const deadline = Date.now() + staleMs + WAIT_BEYOND_STALE_MS;
    for (;;) {
      try {
        if (tryCreate(token)) return;
      } catch (error) {
        throw storeError(`Could not create ${lock}`, error);
      }
      const holder = tokenIn(lock);
      let age: number;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue; // released meanwhile: try again at once
      }
      if (age > staleMs) {
        takeOverStale(holder, token);
        continue;
      }
      if (Date.now() > deadline) {
        const seconds = String(Math.round((staleMs + WAIT_BEYOND_STALE_MS) / 1000));
        throw new HqError("CONFLICT", `The local PR store stayed locked for ${seconds} seconds`, {
          fix: `Delete ${lock} if no KDSah-HQ process is using it.`,
        });
      }
      await sleep(25);
    }
  };

  const release = (token: string): void => {
    if (tokenIn(lock) === token) rmSync(lock, { force: true });
  };

  return {
    read,
    /** Runs `fn` with exclusive access; its result is written if it returns a new store. */
    async update<T>(fn: (store: PrStore) => Promise<{ store?: PrStore; result: T }>): Promise<T> {
      const token = randomBytes(16).toString("hex");
      await acquire(token);
      const heartbeat = setInterval(() => {
        try {
          const now = new Date();
          if (tokenIn(lock) === token) utimesSync(lock, now, now);
        } catch {
          // the next beat tries again
        }
      }, heartbeatMs);
      heartbeat.unref();
      try {
        const { store, result } = await fn(read());
        if (store !== undefined) {
          // Our lock may have been taken over if this process stalled past the stale threshold;
          // writing then could overwrite another process's change.
          if (tokenIn(lock) !== token) {
            throw new HqError("CONFLICT", "Lost the local PR store's lock before writing", {
              fix: "Try again; another process took over the lock while this one was stalled.",
            });
          }
          write(store);
        }
        return result;
      } finally {
        clearInterval(heartbeat);
        release(token);
      }
    },
  };
};

export type PrStoreHandle = ReturnType<typeof createPrStore>;
