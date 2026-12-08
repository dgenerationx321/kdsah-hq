import { describe, expect, it } from "vitest";
import { attentionRose } from "./attention.js";

describe("attentionRose (ADR 0074)", () => {
  it("pulses for items already waiting the first time a counter shows them", () => {
    expect(attentionRose(undefined, 2)).toBe(true);
    expect(attentionRose(undefined, 0)).toBe(false);
  });

  it("pulses only when the count rises, never for the same count again (a remount)", () => {
    expect(attentionRose(2, 2)).toBe(false);
    expect(attentionRose(2, 1)).toBe(false);
    expect(attentionRose(1, 2)).toBe(true);
    expect(attentionRose(0, 1)).toBe(true);
  });
});
