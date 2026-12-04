import { describe, expect, it } from "vitest";
import { createTruecolorFilter, nearest256 } from "./colors.js";

/** Truecolour rewritten for the DOM renderer under the CSP (ADR 0053). */

const ESC = "\u001b";

describe("nearest256", () => {
  it("maps pure colours to the cube and greys to the ramp", () => {
    expect(nearest256(255, 0, 0)).toBe(196);
    expect(nearest256(0, 0, 0)).toBe(16);
    expect(nearest256(128, 128, 128)).toBe(244);
  });
});

describe("createTruecolorFilter", () => {
  it("rewrites 24-bit foreground and background colours and keeps other parameters", () => {
    const filter = createTruecolorFilter();
    expect(filter(`${ESC}[1;38;2;255;0;0mred${ESC}[0m`)).toBe(`${ESC}[1;38;5;196mred${ESC}[0m`);
    expect(filter(`${ESC}[48:2:0:0:0mx`)).toBe(`${ESC}[48;5;16mx`);
    expect(filter(`${ESC}[32mgreen${ESC}[2J`)).toBe(`${ESC}[32mgreen${ESC}[2J`);
  });

  it("holds a sequence cut between chunks until it completes", () => {
    const filter = createTruecolorFilter();
    expect(filter(`a${ESC}[38;2;25`)).toBe("a");
    expect(filter(`5;0;0mb`)).toBe(`${ESC}[38;5;196mb`);
    expect(filter(`c${ESC}`)).toBe("c");
    expect(filter(`[0md`)).toBe(`${ESC}[0md`);
  });
});
