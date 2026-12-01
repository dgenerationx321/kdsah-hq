import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPrStore } from "./store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const bareDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-store-"));
  dirs.push(dir);
  return dir;
};

describe("PR store lock", () => {
  it("a waiter outlasts a lock left fresh by a crashed holder and takes it over", async () => {
    const bare = bareDir();
    // A holder crashed just now: its lock is fresh and nobody will ever refresh or remove it.
    writeFileSync(join(bare, "kdsah-prs.lock"), "crashed-just-now");
    const store = createPrStore(bare, { staleMs: 300 });
    const started = Date.now();
    const result = await store.update(() => Promise.resolve({ result: "ran" }));
    expect(result).toBe("ran");
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  });

  it("a live holder's lock is never taken over while it works past the stale threshold", async () => {
    const bare = bareDir();
    const store = createPrStore(bare, { staleMs: 1_000 });
    const order: string[] = [];
    const slow = store.update(async () => {
      order.push("slow:start");
      await new Promise((resolve) => setTimeout(resolve, 2_500)); // well past the stale threshold
      order.push("slow:end");
      return { result: undefined };
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const fast = store.update(() => {
      order.push("fast");
      return Promise.resolve({ result: undefined });
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(["slow:start", "slow:end", "fast"]);
  });

  it("refuses to write after its lock was taken over while it was stalled", async () => {
    const bare = bareDir();
    const store = createPrStore(bare);
    const lock = join(bare, "kdsah-prs.lock");
    await expect(
      store.update(() => {
        writeFileSync(lock, "a-process-that-took-over"); // what a takeover leaves behind
        return Promise.resolve({ store: { version: 1, next: 1, prs: [] }, result: undefined });
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(existsSync(join(bare, "kdsah-prs.json"))).toBe(false);
    expect(existsSync(lock)).toBe(true); // the other process's lock is left alone
  });
});
