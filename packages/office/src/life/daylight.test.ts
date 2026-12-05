import { describe, expect, it } from "vitest";
import { nightShade } from "./daylight.js";

/** Day / night lighting (§1.15; ADR 0061). */

describe("nightShade", () => {
  it("is light by day, dark at night, and fades through dusk and dawn", () => {
    expect(nightShade(12)).toBe(0);
    expect(nightShade(23)).toBe(0.4);
    expect(nightShade(3)).toBe(0.4);
    expect(nightShade(19, 30)).toBeCloseTo(0.2);
    expect(nightShade(6, 30)).toBeCloseTo(0.2);
    expect(nightShade(7)).toBe(0);
  });
});
