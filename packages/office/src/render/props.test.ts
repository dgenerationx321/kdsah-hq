import { describe, expect, it } from "vitest";
import { generateLayout } from "../layout/generate.js";
import { TILE, TileKind } from "../layout/types.js";
import { officeImages } from "../sprites/atlas.js";
import { propPiece } from "./props.js";

/** Office v2 props (phase-4.md §8, V2): what each room holds and where its art is drawn. */
const images = officeImages();

describe("office v2 props", () => {
  for (const desks of [1, 8, 20]) {
    it(`draws every prop of an office with ${String(desks)} desks from the atlas (no missing frame)`, () => {
      const layout = generateLayout({ seed: "shop", desks });
      for (const f of layout.furniture) {
        const piece = propPiece(f, layout);
        if (piece === undefined) continue;
        expect(images[piece.frame], piece.frame).toBeDefined();
      }
    });
  }

  it("furnishes each room: a meeting table, a fridge and a water cooler, wall decor", () => {
    const layout = generateLayout({ seed: "shop", desks: 8 });
    const kinds = layout.furniture.map((f) => f.kind);
    for (const k of ["meetingTable", "fridge", "waterCooler", "wallDecor"] as const) {
      expect(kinds).toContain(k);
    }
    const war = layout.rooms.find((r) => r.kind === "warRoom")?.rect;
    const table = layout.furniture.find((f) => f.kind === "meetingTable");
    if (war === undefined || table === undefined) throw new Error("war room");
    expect(table.x + table.w).toBeLessThanOrEqual(war.x + war.w - 2);
  });

  it("hangs decor only on wall tiles with floor in front (furniture may stand under it)", () => {
    const layout = generateLayout({ seed: "shop", desks: 8 });
    for (const f of layout.furniture.filter((f) => f.kind === "wallDecor" || f.kind === "clock")) {
      expect(layout.tiles[f.y * layout.cols + f.x]).toBe(TileKind.wall);
      expect(layout.tiles[(f.y + 1) * layout.cols + f.x]).not.toBe(TileKind.wall);
      const piece = propPiece(f, layout);
      // Its art stays on its own wall tile.
      const img = piece === undefined ? undefined : images[piece.frame];
      if (piece === undefined || img === undefined) throw new Error(f.kind);
      expect(piece.x).toBeGreaterThanOrEqual(f.x * TILE);
      expect(piece.y).toBeGreaterThanOrEqual(f.y * TILE);
      expect(piece.x + img.w / 2).toBeLessThanOrEqual((f.x + 1) * TILE);
      expect(piece.y + img.h / 2).toBeLessThanOrEqual((f.y + 1) * TILE);
    }
  });

  it("keeps a way from the war room's door to both whiteboard spots past the table", () => {
    const layout = generateLayout({ seed: "shop", desks: 8 });
    const war = layout.rooms.find((r) => r.kind === "warRoom")?.rect;
    if (war === undefined) throw new Error("war room");
    const doorX = war.x + Math.floor(war.w / 2);
    const start = { x: doorX, y: war.y + war.h - 1 };
    const seen = new Set([start.y * layout.cols + start.x]);
    const queue = [start];
    while (queue.length > 0) {
      const p = queue.shift();
      if (p === undefined) break;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const q = { x: p.x + dx, y: p.y + dy };
        const i = q.y * layout.cols + q.x;
        if (layout.walkable[i] !== 1 || seen.has(i)) continue;
        seen.add(i);
        queue.push(q);
      }
    }
    for (const spot of layout.spots.whiteboard) {
      expect(seen.has(spot.y * layout.cols + spot.x)).toBe(true);
    }
  });

  it("hides no hung piece behind furniture standing in front of it", () => {
    for (const desks of [1, 8, 20]) {
      const layout = generateLayout({ seed: "shop", desks });
      const box = (f: (typeof layout.furniture)[number]) => {
        const piece = propPiece(f, layout);
        const img = piece === undefined ? undefined : images[piece.frame];
        if (piece === undefined || img === undefined) return undefined;
        return { x0: piece.x, y0: piece.y, x1: piece.x + img.w / 2, y1: piece.y + img.h / 2 };
      };
      const hung = layout.furniture.filter((f) => f.kind === "wallDecor" || f.kind === "clock");
      const standing = layout.furniture.filter(
        (f) => !["wallDecor", "clock", "rug", "whiteboard", "meetingTable"].includes(f.kind),
      );
      for (const h of hung) {
        const a = box(h);
        if (a === undefined) continue;
        for (const s of standing) {
          // Plants keep their old placement code; take their footprint and art height.
          const b =
            s.kind === "plant"
              ? {
                  x0: s.x * TILE - 2,
                  y0: s.y * TILE - 14,
                  x1: s.x * TILE + 18,
                  y1: s.y * TILE + 16,
                }
              : box(s);
          if (b === undefined) continue;
          const overlap = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
          expect(overlap, `${h.kind} at ${String(h.x)},${String(h.y)} behind ${s.kind}`).toBe(
            false,
          );
        }
      }
    }
  });

  it("keeps the war room's plants where they were before the table (same random draws)", () => {
    const layout = generateLayout({ seed: "shop", desks: 8 });
    const war = layout.rooms.find((r) => r.kind === "warRoom")?.rect;
    if (war === undefined) throw new Error("war room");
    const plants = layout.furniture
      .filter(
        (f) => f.kind === "plant" && f.y >= war.y && f.y < war.y + war.h && f.x < war.x + war.w,
      )
      .map((f) => [f.x, f.y, f.variant]);
    expect(plants).toMatchInlineSnapshot(`
      [
        [
          1,
          5,
          2,
        ],
        [
          8,
          5,
          2,
        ],
      ]
    `);
  });

  it("joins sofa seats into one sofa of one colour with armrests at its ends", () => {
    const layout = generateLayout({ seed: "shop", desks: 8 });
    const seats = layout.furniture.filter((f) => f.kind === "sofa").sort((a, b) => a.x - b.x);
    const frames = seats.map((f) => propPiece(f, layout)?.frame ?? "");
    expect(new Set(frames.map((f) => f.split(":")[2])).size).toBe(1);
    expect(frames[0]).toMatch(/:L$/u);
    expect(frames.at(-1)).toMatch(/:R$/u);
    for (const f of frames.slice(1, -1)) expect(f).toMatch(/:$/u);
  });
});
