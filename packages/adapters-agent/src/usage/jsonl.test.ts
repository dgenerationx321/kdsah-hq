import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readJsonLines } from "./jsonl.js";

/** P2-15: reading transcripts is bounded per call, whatever a file holds (ADR 0032). */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const file = (text: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-jsonl-"));
  dirs.push(dir);
  const path = join(dir, "t.jsonl");
  writeFileSync(path, text);
  return path;
};

describe("readJsonLines", () => {
  it("skips a line too long to find its end within the scan windows, then reads on", () => {
    const window = 1024;
    // A line of 10 windows without a newline, then a valid line.
    const huge = "x".repeat(window * 10);
    const path = file(`${huge}\n${JSON.stringify({ ok: true })}\n`);
    let offset = 0;
    const seen: unknown[] = [];
    for (let call = 0; call < 10 && seen.length === 0; call += 1) {
      const { lines, nextOffset } = readJsonLines(path, offset, window);
      expect(nextOffset).toBeGreaterThanOrEqual(offset); // the cursor never goes back
      offset = nextOffset;
      seen.push(...lines.map((l) => l.value));
    }
    expect(seen).toEqual([{ ok: true }]);
  });

  it("keeps a partial last line for the next call", () => {
    const path = file(`${JSON.stringify({ a: 1 })}\n{"b":`);
    const first = readJsonLines(path, 0);
    expect(first.lines.map((l) => l.value)).toEqual([{ a: 1 }]);
    expect(readJsonLines(path, first.nextOffset)).toEqual({
      lines: [],
      nextOffset: first.nextOffset,
    });
  });
});
