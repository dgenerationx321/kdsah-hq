import { describe, expect, it } from "vitest";
import { reachable } from "../path/astar.js";
import { generateLayout } from "./generate.js";
import { TileKind, type Layout, type Point, type RoomKind } from "./types.js";

/** The office layout (§1.15; p3-10-office-engine.md, ADR 0058). */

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

/** Every place P3-11 sends an agent to. */
const places = (l: Layout): Point[] => [
  ...l.desks.map((d) => d.seat),
  ...l.spots.lounge,
  ...l.spots.whiteboard,
  l.spots.inbox,
  l.spots.qaGate,
  l.spots.securityGate,
  l.spots.reviewGate,
  l.spots.main,
  l.spots.frontDoor,
];

const SEEDS = Array.from({ length: 40 }, (_, i) => `proj_${String(i)}`);

describe("generateLayout", () => {
  it.each([0, 1, 4, 5, 9, 13, 21, 40])("has every room and enough desks for %i agents", (n) => {
    const l = generateLayout({ seed: "proj_demo", desks: n });
    expect(l.rooms.map((r) => r.kind).sort()).toEqual([...ALL_ROOMS].sort());
    expect(l.desks.length).toBeGreaterThanOrEqual(Math.min(n, 24));
    expect(l.desks.length % 4).toBe(0);
    expect(l.cols).toBe(31);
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

  it("every seat and spot is reachable from the front door, for many projects and sizes", () => {
    for (const n of [1, 6, 13, 21]) {
      for (const seed of SEEDS) {
        const l = generateLayout({ seed, desks: n });
        const seen = reachable(l, l.spots.door);
        for (const p of places(l)) expect(seen[at(l, p)], `${seed} ${JSON.stringify(p)}`).toBe(1);
        // Desks themselves are furniture, not floor to stand on.
        for (const d of l.desks) expect(l.walkable[at(l, d.desk)]).toBe(0);
      }
    }
  });

  it("never puts a plant on or beside a door, a seat or a spot", () => {
    for (const seed of SEEDS) {
      const l = generateLayout({ seed, desks: 9 });
      const kept = new Set(places(l).map((p) => at(l, p)));
      for (const plant of l.furniture.filter((f) => f.kind === "plant")) {
        for (const [dx, dy] of [
          [0, 0],
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const i = at(l, { x: plant.x + dx, y: plant.y + dy });
          if (l.spots.lounge.some((p) => at(l, p) === i) && (dx !== 0 || dy !== 0)) continue;
          expect(l.tiles[i], `${seed} plant at ${String(plant.x)},${String(plant.y)}`).not.toBe(
            TileKind.door,
          );
          if (dx === 0 && dy === 0) expect(kept.has(i)).toBe(false);
        }
      }
    }
  });

  it("keeps desks in place as the team grows: new desks only append", () => {
    let before = generateLayout({ seed: "proj_grow", desks: 1 });
    for (const n of [5, 8, 9, 13, 17, 21, 24]) {
      const after = generateLayout({ seed: "proj_grow", desks: n });
      expect(after.desks.slice(0, before.desks.length)).toEqual(before.desks);
      // The rooms above the dev floor and their decor do not move either.
      const top = (l: Layout) => l.furniture.filter((f) => f.y < 11);
      expect(top(after)).toEqual(top(before));
      before = after;
    }
  });

  it("has room for the whole team in the chai lounge and two places at the whiteboard", () => {
    for (const n of [1, 21, 24]) {
      const l = generateLayout({ seed: "p", desks: n });
      expect(l.spots.lounge.length).toBeGreaterThanOrEqual(21);
      expect(new Set(l.spots.lounge.map((p) => at(l, p))).size).toBe(l.spots.lounge.length);
      expect(l.spots.lounge.every((p) => l.walkable[at(l, p)] === 1)).toBe(true);
      expect(l.spots.whiteboard).toHaveLength(2);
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

  it("grows with the team and treats a bad size as none", () => {
    const small = generateLayout({ seed: "p", desks: 4 });
    const large = generateLayout({ seed: "p", desks: 21 });
    expect(large.rows).toBeGreaterThan(small.rows);
    expect(large.desks.length).toBe(24);
    expect(generateLayout({ seed: "p", desks: Number.NaN })).toEqual(
      generateLayout({ seed: "p", desks: 0 }),
    );
  });

  it("runs the belt from the dev floor side through the three gates to main; nobody walks on it", () => {
    const l = generateLayout({ seed: "p", desks: 5 });
    const xs = l.belt.map((p) => p.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(l.belt.every((p) => l.tiles[at(l, p)] === TileKind.belt)).toBe(true);
    expect(l.belt.every((p) => l.walkable[at(l, p)] === 0)).toBe(true);
    expect(l.belt.at(-1)?.x).toBe(l.cols - 1);
    const gates = l.furniture.filter((f) => f.kind === "gate").map((g) => g.x);
    expect(gates).toEqual([...gates].sort((a, b) => a - b));
    expect([l.spots.qaGate.x, l.spots.securityGate.x, l.spots.reviewGate.x]).toEqual(gates);
  });
});
