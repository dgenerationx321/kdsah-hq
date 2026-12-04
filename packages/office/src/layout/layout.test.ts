import { describe, expect, it } from "vitest";
import { reachable } from "../path/astar.js";
import { generateLayout } from "./generate.js";
import { TileKind, type Layout, type Point, type RoomKind } from "./types.js";

/** The office layout (§1.15; p3-10-office-engine.md). */

const at = (l: Layout, p: Point): number => p.y * l.cols + p.x;

const ALL_ROOMS: RoomKind[] = [
  "warRoom",
  "qaLab",
  "securityRoom",
  "reviewDesk",
  "corridor",
  "devFloor",
  "userDesk",
  "chaiLounge",
];

describe("generateLayout", () => {
  it.each([0, 1, 4, 5, 9, 13, 21, 40])("has every room and enough desks for %i agents", (n) => {
    const l = generateLayout({ seed: "proj_demo", desks: n });
    expect(l.rooms.map((r) => r.kind).sort()).toEqual([...ALL_ROOMS].sort());
    expect(l.desks.length).toBeGreaterThanOrEqual(Math.min(n, 24));
    expect(l.desks.length % 4).toBe(0);
    expect(l.tiles).toHaveLength(l.cols * l.rows);
    expect(l.walkable).toHaveLength(l.cols * l.rows);
    // Rooms are inside the walls and never overlap.
    const owner = new Map<number, RoomKind>();
    for (const r of l.rooms) {
      expect(r.rect.x).toBeGreaterThan(0);
      expect(r.rect.y).toBeGreaterThan(0);
      expect(r.rect.x + r.rect.w).toBeLessThan(l.cols);
      expect(r.rect.y + r.rect.h).toBeLessThan(l.rows);
      for (let y = r.rect.y; y < r.rect.y + r.rect.h; y += 1) {
        for (let x = r.rect.x; x < r.rect.x + r.rect.w; x += 1) {
          const i = y * l.cols + x;
          expect(owner.get(i), `${r.kind} over ${String(owner.get(i))}`).toBeUndefined();
          owner.set(i, r.kind);
        }
      }
    }
  });

  it.each([1, 6, 21])("every seat and spot is reachable from the front door (%i agents)", (n) => {
    for (const seed of ["a", "proj_7Hk2", "another-project"]) {
      const l = generateLayout({ seed, desks: n });
      const seen = reachable(l, l.spots.door);
      const places: Point[] = [
        ...l.desks.map((d) => d.seat),
        ...l.spots.lounge,
        l.spots.whiteboard,
        l.spots.inbox,
        l.spots.qaGate,
        l.spots.securityGate,
        l.spots.reviewGate,
        l.spots.main,
      ];
      for (const p of places) expect(seen[at(l, p)], `${seed} ${JSON.stringify(p)}`).toBe(1);
      // Desks themselves are furniture, not floor to stand on.
      for (const d of l.desks) expect(l.walkable[at(l, d.desk)]).toBe(0);
    }
  });

  it("is the same for the same project and size; another project changes decor, not the plan", () => {
    const a = generateLayout({ seed: "proj_one", desks: 7 });
    expect(generateLayout({ seed: "proj_one", desks: 7 })).toEqual(a);
    const b = generateLayout({ seed: "proj_two", desks: 7 });
    expect([b.cols, b.rows]).toEqual([a.cols, a.rows]);
    expect(b.rooms).toEqual(a.rooms);
    expect(b.desks).toEqual(a.desks);
    expect(b.furniture).not.toEqual(a.furniture);
  });

  it("grows with the team", () => {
    const small = generateLayout({ seed: "p", desks: 4 });
    const large = generateLayout({ seed: "p", desks: 21 });
    expect(large.rows).toBeGreaterThan(small.rows);
    expect(large.desks.length).toBe(24);
  });

  it("runs the belt from the dev floor side through the three gates to main", () => {
    const l = generateLayout({ seed: "p", desks: 5 });
    const xs = l.belt.map((p) => p.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(l.belt.every((p) => l.tiles[at(l, p)] === TileKind.belt)).toBe(true);
    expect(l.belt.at(-1)?.x).toBe(l.cols - 1);
    const gates = l.furniture.filter((f) => f.kind === "gate").map((g) => g.x);
    expect(gates).toEqual([...gates].sort((a, b) => a - b));
    expect([l.spots.qaGate.x, l.spots.securityGate.x, l.spots.reviewGate.x]).toEqual(gates);
  });
});
