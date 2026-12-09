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
      expect(piece?.x).toBeGreaterThanOrEqual(f.x * TILE);
      expect(piece?.y).toBeGreaterThanOrEqual(f.y * TILE);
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
