import { describe, expect, it } from "vitest";
import { HqError, type ActionRow, type PrDiff } from "@kdsah-hq/shared";
import type { ProjectRegistry } from "../projects/registry.js";
import { AUTOPILOT_OFF, createAutoMerger } from "./auto-merge.js";

/** OQ-37, ADR 0086: what Autopilot merges and what it leaves to the user. */

const HEAD = "a".repeat(40);

const world = (opts: {
  mode?: "copilot" | "autopilot";
  autoMerge?: boolean;
  status?: "active" | "paused";
  files?: string[];
  truncated?: boolean;
  checkedSha?: string;
  ref?: string;
  mergeFails?: "conflict" | "down" | "forbidden" | "off";
  /** Notes already said (another run of HQ). */
  said?: string[];
  diffHead?: string;
}) => {
  const appended: unknown[] = [];
  const merged: string[] = [];
  let diffs = 0;
  const action = {
    id: "act_1",
    kind: "merge",
    status: "open",
    prNumber: 7,
    taskId: "M1-T01",
    ...(opts.ref === undefined ? {} : { ref: opts.ref }),
  } as unknown as ActionRow;
  const messages: Record<string, { fromId: string; toId: string; body: string }> = {};
  for (const [i, body] of (opts.said ?? []).entries()) {
    messages[`m${String(i)}`] = { fromId: "hq", toId: "user", body };
  }
  const state = {
    messages,
    actions: { act_1: action },
    pullRequests: { "7": { headSha: HEAD, checkedSha: opts.checkedSha ?? HEAD } },
  };
  const registry = {
    get: () => ({ status: opts.status ?? "active" }),
    config: () => ({
      mode: opts.mode ?? "autopilot",
      limits: { autoMerge: opts.autoMerge ?? true },
    }),
    runtime: () => ({
      engine: { state: (name: keyof typeof state) => state[name] },
      store: {
        append: (e: unknown) => {
          appended.push(e);
          const m = e as { messageId: string; fromId: string; toId: string; body: string };
          messages[m.messageId] = m;
        },
      },
    }),
  } as unknown as ProjectRegistry;
  const merger = createAutoMerger({
    registry,
    logger: { info: () => undefined, warn: () => undefined } as never,
    prDiff: () => {
      diffs += 1;
      return Promise.resolve({
        base: "b".repeat(40),
        head: opts.diffHead ?? HEAD,
        files: (opts.files ?? ["src/app.ts"]).map((path) => ({
          path,
          status: "modified",
          additions: 1,
          deletions: 0,
        })),
        truncated: opts.truncated ?? false,
      } as PrDiff);
    },
    merge: (_p, id, head) => {
      if (opts.mergeFails === "conflict") {
        return Promise.reject(new HqError("CONFLICT", "GitHub could not do the merge: conflict"));
      }
      if (opts.mergeFails === "down") return Promise.reject(new Error("socket hang up"));
      if (opts.mergeFails === "forbidden") {
        return Promise.reject(new HqError("FORBIDDEN", "The token may not merge"));
      }
      if (opts.mergeFails === "off") return Promise.reject(new HqError("CONFLICT", AUTOPILOT_OFF));
      merged.push(`${id}@${head}`);
      return Promise.resolve(action);
    },
  });
  return { merger, appended, merged, diffs: () => diffs };
};

const notes = (appended: unknown[]) =>
  appended.map((e) => (e as { body: string; toId: string }).body);

describe("Autopilot merge", () => {
  it("merges an ordinary PR at the head its checks ran on", async () => {
    const w = world({});
    await w.merger.run("p");
    expect(w.merged).toEqual([`act_1@${HEAD}`]);
    expect(w.appended).toEqual([]);
  });

  it("merges nothing in Copilot, without the setting, or while the project is paused", async () => {
    for (const opts of [
      { mode: "copilot" as const },
      { autoMerge: false },
      { status: "paused" as const },
    ]) {
      const w = world(opts);
      await w.merger.run("p");
      expect(w.merged, JSON.stringify(opts)).toEqual([]);
      expect(w.diffs()).toBe(0);
    }
  });

  it("leaves risky PRs to the user once, with the reason and the path", async () => {
    const w = world({ files: ["src/app.ts", ".github/workflows/ci.yml"] });
    await w.merger.run("p");
    await w.merger.run("p");
    expect(w.merged).toEqual([]);
    expect(notes(w.appended)).toEqual([
      "Autopilot left PR #7 (at aaaaaaa) for you to merge: it changes CI, git hooks or files that run by themselves (.github/workflows/ci.yml). It is in your Inbox.",
    ]);
    const s = world({ files: [".env"] });
    await s.merger.run("p");
    expect(notes(s.appended)[0]).toContain("secrets or keys");
    const t = world({ truncated: true });
    await t.merger.run("p");
    expect(notes(t.appended)[0]).toContain("could not see its whole diff");
  });

  it("never merges a head its checks did not run on, a diff of another head, or a revert", async () => {
    const unchecked = world({ checkedSha: "c".repeat(40) });
    await unchecked.merger.run("p");
    expect(unchecked.merged).toEqual([]);
    const moved = world({ diffHead: "d".repeat(40) });
    await moved.merger.run("p");
    expect(moved.merged).toEqual([]);
    expect(notes(moved.appended)[0]).toContain("whole diff");
    const revert = world({ ref: `revert:M1-T01:${HEAD}` });
    await revert.merger.run("p");
    expect(revert.merged).toEqual([]);
  });

  it("leaves a refused merge to the user with the reason, and does not try that head again", async () => {
    const w = world({ mergeFails: "conflict" });
    await w.merger.run("p");
    await w.merger.run("p");
    expect(w.diffs()).toBe(1);
    expect(notes(w.appended)[0]).toContain(
      "the merge was refused (GitHub could not do the merge: conflict)",
    );
  });

  it("tries again at the next poll when the provider was briefly down", async () => {
    const w = world({ mergeFails: "down" });
    await w.merger.run("p");
    await w.merger.run("p");
    expect(w.diffs()).toBe(2);
    expect(w.appended).toEqual([]);
  });

  it("tells the user when the provider forbids the merge, once", async () => {
    const w = world({ mergeFails: "forbidden" });
    await w.merger.run("p");
    await w.merger.run("p");
    expect(w.diffs()).toBe(1);
    expect(notes(w.appended)[0]).toContain("The token may not merge");
  });

  it("says nothing and looks again when a pause or the setting stopped it at the last check", async () => {
    const w = world({ mergeFails: "off" });
    await w.merger.run("p");
    await w.merger.run("p");
    expect(w.appended).toEqual([]);
    expect(w.diffs()).toBe(2);
  });

  it("does not repeat a note an earlier run of HQ already left for this head", async () => {
    const said =
      "Autopilot left PR #7 (at aaaaaaa) for you to merge: it changes secrets or keys (.env). It is in your Inbox.";
    const w = world({ files: [".env"], said: [said] });
    await w.merger.run("p");
    expect(w.appended).toEqual([]);
  });
});
