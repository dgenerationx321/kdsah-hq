import { describe, expect, it } from "vitest";
import { generateLayout } from "../layout/generate.js";
import { TileKind } from "../layout/types.js";
import { officeImages } from "../sprites/atlas.js";
import { FACE_DROP, ROOM_TILE } from "../sprites/room-art.js";
import { roomAt, roomFrames } from "./room-plan.js";

/** Office v2 rooms (phase-4.md §8): which art each tile shows. */
const layout = generateLayout({ seed: "shop", desks: 8 });
const kindAt = (x: number, y: number) => layout.tiles[y * layout.cols + x];
const frames = (x: number, y: number) => roomFrames(layout, x, y).map((p) => p.frame);
const images = officeImages();

const everyTile = (): [number, number][] => {
  const all: [number, number][] = [];
  for (let y = 0; y < layout.rows; y += 1)
    for (let x = 0; x < layout.cols; x += 1) all.push([x, y]);
  return all;
};

describe("office v2 room art", () => {
  it("draws every frame it names from the atlas, at twice the world's scale", () => {
    for (const [x, y] of everyTile()) {
      for (const piece of roomFrames(layout, x, y)) {
        const img = images[piece.frame];
        expect(img, piece.frame).toBeDefined();
        expect(img?.w).toBe(ROOM_TILE);
        // Faces reach into the row in front; daylight spreads a little further down.
        const tall = piece.frame.startsWith("room2:face:")
          ? ROOM_TILE + FACE_DROP
          : piece.frame === "room2:light"
            ? 40
            : ROOM_TILE;
        expect(img?.h).toBe(tall);
      }
    }
  });

  it("shows a wall's face where floor is in front of it, and its cap where more wall is", () => {
    for (const [x, y] of everyTile()) {
      if (kindAt(x, y) !== TileKind.wall) continue;
      const below = y + 1 < layout.rows ? kindAt(x, y + 1) : TileKind.wall;
      const shown = frames(x, y);
      // The belt leaving the map has no room to stand in: the wall over it shows its cap.
      if (below === TileKind.wall || below === TileKind.belt) expect(shown[0]).toBe("room2:cap");
      else expect(shown[0]).toMatch(/^room2:face:/u);
    }
  });

  it("panels a face in the colours of the room it faces, with windows on the outer north wall", () => {
    const war = layout.rooms.find((r) => r.kind === "warRoom")?.rect;
    const qa = layout.rooms.find((r) => r.kind === "qaLab")?.rect;
    if (war === undefined || qa === undefined) throw new Error("rooms");
    expect(frames(war.x, war.y - 1)[0]).toMatch(/^room2:face:teal:/u);
    expect(frames(qa.x, qa.y - 1)[0]).toMatch(/^room2:face:mint:/u);
    const north = Array.from({ length: layout.cols }, (_, x) => frames(x, 0)[0] ?? "");
    expect(north.some((f) => f.includes(":window:"))).toBe(true);
  });

  it("gives each room its own floor and casts the wall's shadow below its face", () => {
    const looks = new Map<string, Set<string>>();
    for (const [x, y] of everyTile()) {
      const room = roomAt(layout, x, y);
      const k = kindAt(x, y);
      if (room === undefined || k === TileKind.belt || k === TileKind.door) continue;
      const first = frames(x, y)[0] ?? "";
      const look = first.split(":")[2] ?? "";
      looks.set(room, (looks.get(room) ?? new Set()).add(look));
    }
    // One look per room, and no two rooms of the top band share one.
    for (const set of looks.values()) expect(set.size).toBe(1);
    const top = ["warRoom", "qaLab", "securityRoom", "reviewDesk"].map(
      (r) => [...(looks.get(r) ?? [])][0],
    );
    expect(new Set(top).size).toBe(4);
    const war = layout.rooms.find((r) => r.kind === "warRoom")?.rect;
    if (war === undefined) throw new Error("war room");
    const shade = roomFrames(layout, war.x + 1, war.y).find((p) => p.frame === "room2:shade:top");
    expect(shade).toEqual({ frame: "room2:shade:top", pass: 2, dy: FACE_DROP / 2 });
  });

  it("frames each doorway the way its wall runs", () => {
    for (const r of layout.rooms.filter((r) => ["warRoom", "qaLab"].includes(r.kind))) {
      const x = r.rect.x + Math.floor(r.rect.w / 2);
      expect(frames(x, r.rect.y + r.rect.h)).toEqual(["room2:door:across"]);
    }
    const user = layout.rooms.find((r) => r.kind === "userDesk")?.rect;
    if (user === undefined) throw new Error("user desk");
    expect(frames(user.x - 1, user.y + 1)).toEqual(["room2:door:along"]);
    // The face above that door is panelled for a room beside it, never the corridor's slate.
    expect(frames(user.x - 1, user.y)[0]).not.toMatch(/:slate:/u);
  });

  it("puts no face over the belt where it leaves the map", () => {
    const beltY =
      everyTile().find(([x, y]) => x === layout.cols - 1 && kindAt(x, y) === TileKind.belt)?.[1] ??
      -1;
    expect(beltY).toBeGreaterThan(0);
    expect(frames(layout.cols - 1, beltY - 1)[0]).toBe("room2:cap");
  });

  it("draws shadows only on the floor, never over a wall face", () => {
    for (const [x, y] of everyTile()) {
      for (const piece of roomFrames(layout, x, y)) {
        if (piece.frame === "room2:shade:top")
          expect(piece).toMatchObject({ pass: 2, dy: FACE_DROP / 2 });
        if (piece.frame === "room2:shade:left") expect(piece.pass).toBe(0);
        if (piece.frame.startsWith("room2:face:")) expect(piece.pass).toBe(1);
      }
    }
  });

  it("keeps the same art for the same project (a change of the variation shows here)", () => {
    expect([frames(2, 2), frames(3, 0), frames(10, 8), frames(5, 14)]).toMatchInlineSnapshot(`
      [
        [
          "room2:floor:teal:3",
        ],
        [
          "room2:face:teal:plain:0",
        ],
        [],
        [
          "room2:floor:oak:3",
        ],
      ]
    `);
  });

  it("lets daylight fall only below the outer north wall's windows (V3)", () => {
    for (const [x, y] of everyTile()) {
      const light = roomFrames(layout, x, y).find((p) => p.frame === "room2:light");
      if (light === undefined) continue;
      expect(y).toBe(1);
      expect(frames(x, 0)[0]).toMatch(/:window:/u);
      expect(light).toEqual({ frame: "room2:light", pass: 2, dy: FACE_DROP / 2 });
    }
    expect(everyTile().some(([x, y]) => frames(x, y).includes("room2:light"))).toBe(true);
    expect(images["room2:light"]).toBeDefined();
    // Where decor hangs there is no window, so no daylight below it.
    for (const f of layout.furniture.filter((f) => f.kind === "wallDecor" && f.y === 0)) {
      expect(frames(f.x, 0)[0]).toMatch(/:plain:/u);
      expect(frames(f.x, 1)).not.toContain("room2:light");
    }
    expect(images["room2:shadow"]).toBeDefined();
  });

  it("frames doorways, keeps the belt's own art, and is the same on every run", () => {
    for (const [x, y] of everyTile()) {
      if (kindAt(x, y) === TileKind.door) expect(frames(x, y)[0]).toMatch(/^room2:door:/u);
      if (kindAt(x, y) === TileKind.belt) expect(frames(x, y)).toEqual([]);
    }
    const again = generateLayout({ seed: "shop", desks: 8 });
    for (const [x, y] of everyTile())
      expect(roomFrames(again, x, y)).toEqual(roomFrames(layout, x, y));
    expect(roomFrames(layout, -1, 0)).toEqual([]);
  });
});
