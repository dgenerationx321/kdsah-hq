import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { HqError, hqErrorFromZod } from "@kdsah-hq/shared";

const StoredPrSchema = z.strictObject({
  number: z.number().int().positive(),
  branch: z.string().min(1),
  title: z.string().min(1),
  body: z.string(),
  state: z.enum(["open", "merged", "closed"]),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  mergeSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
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

/**
 * Pull requests of a local bare repo, kept next to it in `kdsah-prs.json`. Different processes use
 * it (the fake agent opens PRs, the daemon lists and merges them), so every change holds a lock file
 * and every write is atomic (temp file + rename).
 */
export const createPrStore = (bare: string) => {
  const file = join(bare, "kdsah-prs.json");
  const lock = join(bare, "kdsah-prs.lock");

  const read = (): PrStore => {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return { version: 1, next: 1, prs: [] };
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
    const temp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(temp, `${JSON.stringify(StoreSchema.parse(store), null, 2)}\n`);
    renameSync(temp, file);
  };

  const acquire = async (): Promise<void> => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        writeFileSync(lock, String(process.pid), { flag: "wx" });
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      try {
        // A lock older than 30 s was left by a crashed process.
        if (Date.now() - statSync(lock).mtimeMs > 30_000) rmSync(lock, { force: true });
      } catch {
        // removed meanwhile
      }
      if (Date.now() > deadline) {
        throw new HqError("CONFLICT", "The local PR store stayed locked for 10 seconds", {
          fix: `Delete ${lock} if no KDSah-HQ process is using it.`,
        });
      }
      await sleep(25);
    }
  };

  return {
    read,
    /** Runs `fn` with exclusive access; its result is written if it returns a new store. */
    async update<T>(fn: (store: PrStore) => Promise<{ store?: PrStore; result: T }>): Promise<T> {
      await acquire();
      try {
        const { store, result } = await fn(read());
        if (store !== undefined) write(store);
        return result;
      } finally {
        rmSync(lock, { force: true });
      }
    },
  };
};

export type PrStoreHandle = ReturnType<typeof createPrStore>;
