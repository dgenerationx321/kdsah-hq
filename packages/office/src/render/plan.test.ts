import { describe, expect, it } from "vitest";
import { assignDesks, facingFor, fitZoom, variantOf, walkAt, type OfficeAgent } from "./plan.js";
import { nightShade } from "../life/daylight.js";

/** The renderer's pure decisions (P3-10 part B). */

const agent = (id: string): OfficeAgent => ({ id, role: "frontend-dev", name: id });

describe("fitZoom", () => {
  it("takes the largest whole zoom from 2 up, and fills the space below that", () => {
    const layout = { cols: 31, rows: 22 }; // 496 x 352 px at zoom 1
    expect(fitZoom(layout, 1200, 800)).toBe(2);
    expect(fitZoom(layout, 1600, 1100)).toBe(3);
    expect(fitZoom(layout, 400, 300)).toBeCloseTo(400 / 496);
    expect(fitZoom(layout, 914, 626)).toBeCloseTo(626 / 352);
    expect(fitZoom(layout, 10, 10)).toBe(0.25);
    expect(fitZoom(layout, 0, 0)).toBe(1);
  });
});

describe("assignDesks", () => {
  it("keeps desks, fills free ones in order, and frees a leaver's desk", () => {
    const first = assignDesks([agent("a"), agent("b"), agent("c")], 8);
    expect([...first]).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]);
    // b leaves, d joins: d takes b's desk; a and c stay.
    const second = assignDesks([agent("a"), agent("c"), agent("d")], 8, first);
    expect(second.get("a")).toBe(0);
    expect(second.get("c")).toBe(2);
    expect(second.get("d")).toBe(1);
    // More agents than desks: the extra ones get none.
    expect(assignDesks([agent("a"), agent("b")], 1).size).toBe(1);
  });
});

describe("walking", () => {
  it("faces the way it steps; left is the side frame mirrored", () => {
    expect(facingFor({ x: 1, y: 1 }, { x: 2, y: 1 })).toEqual({ facing: "side", mirror: false });
    expect(facingFor({ x: 1, y: 1 }, { x: 0, y: 1 })).toEqual({ facing: "side", mirror: true });
    expect(facingFor({ x: 1, y: 1 }, { x: 1, y: 0 })).toEqual({ facing: "up", mirror: false });
    expect(facingFor({ x: 1, y: 1 }, { x: 1, y: 2 })).toEqual({ facing: "down", mirror: false });
  });

  it("moves along the path at four tiles a second, alternating steps, and arrives", () => {
    const path = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ];
    expect(walkAt(path, 0)).toMatchObject({ x: 0, y: 0, frame: "side-a", done: false });
    expect(walkAt(path, 125)).toMatchObject({ x: 0.5, y: 0, frame: "side-a" });
    const mid = walkAt(path, 300);
    expect(mid).toMatchObject({ x: 1, frame: "down-a" });
    expect(walkAt(path, 160).frame).toBe("side-b");
    expect(mid.y).toBeCloseTo(0.2);
    expect(walkAt(path, 500)).toMatchObject({ x: 1, y: 1, done: true });
    expect(walkAt([{ x: 3, y: 4 }], 0)).toMatchObject({ x: 3, y: 4, done: true });
  });

  it("gives an agent the same look every time", () => {
    expect(variantOf("meera")).toBe(variantOf("meera"));
    expect(new Set(["a", "b", "c", "d", "e", "f"].map(variantOf)).size).toBeGreaterThan(1);
  });
});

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
