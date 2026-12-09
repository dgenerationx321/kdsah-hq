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
        expect(img?.h).toBe(
          piece.frame.startsWith("room2:face:") ? ROOM_TILE + FACE_DROP : ROOM_TILE,
        );
      }
    }
  });

  it("shows a wall's face where floor is in front of it, and its cap where more wall is", () => {
    for (const [x, y] of everyTile()) {
      if (kindAt(x, y) !== TileKind.wall) continue;
      const below = y + 1 < layout.rows ? kindAt(x, y + 1) : TileKind.wall;
      const shown = frames(x, y);
      if (below === TileKind.wall) expect(shown[0]).toBe("room2:cap");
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
