import { describe, expect, it } from "vitest";
import { TILE } from "../layout/types.js";
import { AGENT_FRAME_NAMES } from "../sprites/agents.js";
import { AVATAR_POSES } from "../sprites/avatar.js";
import { AgentStatusSchema } from "@kdsah-hq/shared";
import {
  LABELLED_ROOMS,
  POSE_OF,
  TAG_LOOK,
  tagStatusOf,
  adaptResolution,
  assignDesks,
  deskKindOf,
  facingFor,
  fitZoom,
  personAt,
  ROOM_ICONS,
  variantOf,
  walkAt,
  type OfficeAgent,
} from "./plan.js";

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

describe("the redesign's art in the office (R3)", () => {
  it("gives every frame the office's life asks for a pose of the new art", () => {
    for (const frame of AGENT_FRAME_NAMES) expect(AVATAR_POSES).toContain(POSE_OF[frame]);
  });

  it("stands a person on its tile, and seats one centred on its two-tile desk in front of the chair", () => {
    const standing = personAt(3, 5, "down-stand");
    // Feet (art row 56 at half scale: 28) on the tile's bottom edge, centred on the tile.
    expect(standing.top + 28).toBe(6 * TILE);
    expect(standing.left + 10).toBe(3 * TILE + 8);
    const seated = personAt(3, 5, "type-0");
    expect(seated.left + 10).toBe(4 * TILE); // the middle of the desk's two tiles
    // Depth: the desk (row above, +8) < the seated agent < a walker on the seat row < the chair (+3).
    expect(4 * TILE + 8).toBeLessThan(seated.z);
    expect(seated.z).toBeLessThan(standing.z);
    expect(standing.z).toBeLessThan(5 * TILE + 3);
  });

  it("keeps each desk's look per project and desk, with both kinds in an office", () => {
    expect(deskKindOf("proj_a", 4)).toBe(deskKindOf("proj_a", 4));
    const kinds = new Set(Array.from({ length: 12 }, (_, i) => deskKindOf("proj_a", i)));
    expect(kinds).toEqual(new Set(["monitors", "laptop"]));
  });
});

describe("name tags and room labels (R3b)", () => {
  it("reads every agent status as a tag status with its own shape", () => {
    for (const s of AgentStatusSchema.options) expect(TAG_LOOK[tagStatusOf(s)]).toBeDefined();
    expect(tagStatusOf("needs_input")).toBe("needsYou");
    expect(tagStatusOf("offline")).toBe("away");
    // Status is never colour alone: each tag status has its own glyph.
    const glyphs = Object.values(TAG_LOOK).map((l) => l.glyph);
    expect(new Set(glyphs).size).toBe(glyphs.length);
  });

  it("labels every room but the corridor", () => {
    expect(LABELLED_ROOMS).not.toContain("corridor");
    expect(LABELLED_ROOMS).toHaveLength(7);
  });
});

describe("adaptive resolution (§1.16)", () => {
  const base = { base: 1, active: true, low: 0, high: 0 };
  it("draws with fewer pixels after a second under 40 fps while active, never below half", () => {
    expect(adaptResolution({ ...base, current: 1, fps: 21 }).next).toBe(0.75);
    expect(adaptResolution({ ...base, current: 0.6, fps: 21 }).next).toBe(0.5);
    expect(adaptResolution({ ...base, current: 0.5, fps: 10 }).next).toBe(0.5);
  });

  it("never changes while idle or while keeping up, and climbs back after five good seconds", () => {
    expect(adaptResolution({ ...base, current: 1, fps: 20, active: false }).next).toBe(1);
    expect(adaptResolution({ ...base, current: 1, fps: 50 }).next).toBe(1);
    let s = { next: 0.75, low: 0, high: 0 };
    for (let i = 0; i < 4; i += 1) {
      s = adaptResolution({ ...base, current: s.next, fps: 59, high: s.high });
      expect(s.next).toBe(0.75);
    }
    s = adaptResolution({ ...base, current: s.next, fps: 59, high: s.high });
    expect(s.next).toBe(1);
  });
});

describe("reactions (R4)", () => {
  it("draws every reaction with a pose of the new art", () => {
    for (const f of ["wave-0", "wave-1", "hand-up", "celebrate", "scratch", "chai"] as const) {
      expect(AVATAR_POSES).toContain(POSE_OF[f]);
    }
    expect(POSE_OF["wave-0"]).not.toBe(POSE_OF["wave-1"]);
  });

  it("gives every labelled room a 7 by 7 pixel icon for its name pill (V3)", () => {
    for (const kind of LABELLED_ROOMS) {
      const icon = ROOM_ICONS[kind];
      expect(icon).toHaveLength(7);
      for (const row of icon) expect(row).toMatch(/^[#.]{7}$/u);
      expect(icon.join("")).toContain("#");
    }
    expect(new Set(LABELLED_ROOMS.map((k) => ROOM_ICONS[k].join(""))).size).toBe(
      LABELLED_ROOMS.length,
    );
  });
});
