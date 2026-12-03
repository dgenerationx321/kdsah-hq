import { describe, expect, it } from "vitest";
import { lastTerminalLines } from "./terminal-text.js";

/** P2-14: a CLI's terminal output reduced to its last plain lines (ADR 0033 §1). */

const ESC = "\u001b";

describe("lastTerminalLines", () => {
  it("removes every kind of escape sequence", () => {
    const text = `${ESC}]0;codex${String.fromCharCode(7)}${ESC}]8;;https://x.test${ESC}\\link${ESC}]8;;${ESC}\\ ${ESC}[1;32mgreen${ESC}[0m ${ESC}[>1u${ESC}(B${ESC}7done`;
    expect(lastTerminalLines(text)).toBe("link green done");
  });

  it("keeps a redrawn screen as many lines, so only its last ones count", () => {
    const rows = Array.from(
      { length: 30 },
      (_, i) => `${ESC}[${String(i + 1)};1Hrow ${String(i + 1)}`,
    ).join("");
    const out = lastTerminalLines(
      `${rows}${ESC}[31;1HYou've hit your usage limit. Try again in 2 hours.`,
      3,
    );
    expect(out.split("\n")).toEqual([
      "row 29",
      "row 30",
      "You've hit your usage limit. Try again in 2 hours.",
    ]);
  });

  it("splits on every newline style and drops blank lines", () => {
    expect(lastTerminalLines("a\r\nb\rc\n\n\nd", 10)).toBe("a\nb\nc\nd");
  });
});
