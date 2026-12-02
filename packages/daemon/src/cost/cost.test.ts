import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPriceTable } from "./prices.js";
import { allowedTranscript, transcriptRoots } from "./transcripts.js";

/** P2-15: price table and transcript paths (ADR 0032). */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-cost-"));
  dirs.push(dir);
  return dir;
};

describe("transcript paths (ADR 0032 §2)", () => {
  it("are the CLIs' own folders for this user", () => {
    expect(transcriptRoots({}, "/home/u")).toEqual([
      join("/home/u", ".claude", "projects"),
      join("/home/u", ".codex", "sessions"),
    ]);
    expect(transcriptRoots({ CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x" }, "/home/u")).toEqual([
      join("/c", "projects"),
      join("/x", "sessions"),
    ]);
  });

  it("accept only an existing .jsonl inside one of them", () => {
    const root = temp();
    const projects = join(root, "projects");
    mkdirSync(join(projects, "ws"), { recursive: true });
    const good = join(projects, "ws", "s.jsonl");
    writeFileSync(good, "");
    const outside = join(temp(), "secret.jsonl");
    writeFileSync(outside, "");
    writeFileSync(join(projects, "ws", "notes.txt"), "");
    expect(allowedTranscript(good, [projects])).toBeDefined();
    expect(allowedTranscript(outside, [projects])).toBeUndefined();
    expect(allowedTranscript(join(projects, "ws", "notes.txt"), [projects])).toBeUndefined();
    expect(allowedTranscript(join(projects, "ws", "missing.jsonl"), [projects])).toBeUndefined();
    expect(allowedTranscript("relative.jsonl", [projects])).toBeUndefined();
    try {
      symlinkSync(outside, join(projects, "ws", "link.jsonl"));
    } catch {
      return; // no link permission on this account
    }
    expect(allowedTranscript(join(projects, "ws", "link.jsonl"), [projects])).toBeUndefined();
  });
});

describe("price table (ADR 0032 §1)", () => {
  it("uses the shipped table, a valid home override, and falls back from a damaged one", () => {
    const home = temp();
    const table = createPriceTable(home);
    expect(table().models["claude-opus-5-5"]?.input).toBe(4);
    writeFileSync(
      join(home, "prices.json"),
      JSON.stringify({
        version: 1,
        updatedAt: "2026-12-01",
        currency: "USD",
        models: { "m-1": { input: 1, output: 2 } },
      }),
    );
    expect(Object.keys(table().models)).toEqual(["m-1"]);
    writeFileSync(join(home, "prices.json"), "{ broken");
    expect(table().models["claude-opus-5-5"]?.input).toBe(4);
  });
});
