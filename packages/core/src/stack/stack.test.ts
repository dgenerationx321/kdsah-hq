import { describe, expect, it } from "vitest";
import type { StackEntry } from "@kdsah-hq/shared";
import { summarizeKnowledge } from "../knowledge/summary.js";
import { detectStacks, mergeRegistry } from "./detect.js";

/** P2-03: stack detection (§1.10 stack registry) and the knowledge summary, pure. */

const entry = (id: string, over: Partial<StackEntry> = {}): StackEntry => ({
  version: 1,
  id,
  label: id,
  detect: { files: [], packages: [] },
  domains: [],
  env: [],
  skills: [],
  notes: [],
  ...over,
});

describe("detectStacks", () => {
  const entries = [
    entry("nextjs", {
      detect: { files: ["next.config.js"], packages: ["next"] },
      domains: ["nextjs.org"],
      notes: ["App Router and Pages Router differ"],
    }),
    entry("django", { detect: { files: [], packages: ["django"] } }),
    entry("docker", { detect: { files: ["Dockerfile"], packages: [] } }),
  ];

  it("matches by package (exact locked version first) or by file", () => {
    const stacks = detectStacks(entries, {
      packages: { next: { declared: "^15.0.0", locked: "15.1.4" }, django: { declared: "5.1" } },
      files: new Set(["Dockerfile"]),
    });
    expect(stacks.map((s) => [s.id, s.versions])).toEqual([
      ["nextjs", { next: "15.1.4" }],
      ["django", { django: "5.1 (declared)" }],
      ["docker", {}],
    ]);
    expect(stacks[0]).toMatchObject({ domains: ["nextjs.org"], notes: [expect.any(String)] });
  });

  it("finds nothing in an empty repository", () => {
    expect(detectStacks(entries, { packages: {}, files: new Set() })).toEqual([]);
  });

  it("lets a project's confirmed entry replace the shipped one", () => {
    const merged = mergeRegistry(
      [entry("nextjs", { label: "shipped" }), entry("vue")],
      [entry("nextjs", { label: "ours" }), entry("acme-sdk")],
    );
    expect(merged.map((e) => `${e.id}:${e.label}`)).toEqual([
      "acme-sdk:acme-sdk",
      "nextjs:ours",
      "vue:vue",
    ]);
  });
});

describe("summarizeKnowledge", () => {
  it("says when there is no knowledge folder or it is empty", () => {
    expect(summarizeKnowledge(undefined)).toMatch(/no `knowledge\/` folder/u);
    expect(summarizeKnowledge({ decisions: [] })).toMatch(/empty/u);
  });

  it("gives openings, decision names and latest lessons with the full files' paths", () => {
    const text = summarizeKnowledge({
      architecture: `# Architecture\n\nNext.js app with a Postgres database.\n\n${"detail ".repeat(200)}`,
      conventions: "Use named exports.",
      lessons: "# Lessons\n- one\n- two\n- three\n- four\n- five\n- six",
      decisions: Array.from({ length: 12 }, (_, i) => `${String(i + 10)}-d.md`),
    });
    expect(text).toContain("knowledge/architecture.md");
    expect(text).toContain("Next.js app with a Postgres database.");
    expect(text).toContain("Use named exports.");
    expect(text).toContain("and 2 more");
    expect(text).toContain("- six");
    expect(text).not.toContain("- one");
    expect(text.length).toBeLessThanOrEqual(2_000);
  });
});
