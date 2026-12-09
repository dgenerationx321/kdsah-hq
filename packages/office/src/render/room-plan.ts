import { TileKind, type Layout, type RoomKind } from "../layout/types.js";
import {
  FACE_DROP,
  FACE_VARIANTS,
  FLOOR_VARIANTS,
  roomNoise,
  type FaceKind,
  type FloorLook,
  type Wainscot,
} from "../sprites/room-art.js";

/**
 * Which office v2 room art each tile shows (docs/plans/phase-4.md §8): a floor of its room's own look, a
 * wall's cap or its face (the face of a wall with floor in front of it, panelled in the colours of the
 * room it faces, with windows on the outer north wall and lamps inside), doorways, and the soft shadows
 * walls cast on the floor. Pure, so it is tested without a GPU; the cached room layer draws the frames
 * in order at half scale.
 */

const FLOOR_OF: Record<RoomKind, FloorLook> = {
  warRoom: "teal",
  qaLab: "lab",
  securityRoom: "secure",
  reviewDesk: "walnut",
  corridor: "stone",
  devFloor: "oak",
  userDesk: "clay",
  chaiLounge: "honey",
};

const WAINSCOT_OF: Record<RoomKind, Wainscot> = {
  warRoom: "teal",
  qaLab: "mint",
  securityRoom: "slate",
  reviewDesk: "wood",
  corridor: "slate",
  devFloor: "teal",
  userDesk: "clay",
  chaiLounge: "wood",
};

/** The room a tile lies in, if any (walls and doors lie in none). */
export const roomAt = (layout: Layout, x: number, y: number): RoomKind | undefined => {
  for (const r of layout.rooms) {
    const { rect } = r;
    if (x >= rect.x && y >= rect.y && x < rect.x + rect.w && y < rect.y + rect.h) return r.kind;
  }
  return undefined;
};

const isWall = (layout: Layout, x: number, y: number): boolean => {
  if (x < 0 || y < 0 || x >= layout.cols || y >= layout.rows) return true;
  return layout.tiles[y * layout.cols + x] === TileKind.wall;
};

/**
 * The room a wall's face looks into: the room in front, or for a doorway in front, the room beside it
 * (a door lies in no room).
 */
const facingRoom = (layout: Layout, x: number, y: number): RoomKind =>
  roomAt(layout, x, y) ??
  roomAt(layout, x - 1, y) ??
  roomAt(layout, x + 1, y) ??
  roomAt(layout, x, y + 1) ??
  "corridor";

/** Belt tiles keep their own animated art (the corridor's floor is drawn under nothing else). */
const isBelt = (layout: Layout, x: number, y: number): boolean =>
  layout.tiles[y * layout.cols + x] === TileKind.belt;

/** The floor frame of a room at a tile. */
export const floorFrame = (look: FloorLook, x: number, y: number): string =>
  `room2:floor:${look}:${String(Math.floor(roomNoise(x, y, 11) * FLOOR_VARIANTS))}`;

/** Whether decor hangs on a wall tile. */
const hangsAt = (layout: Layout, x: number, y: number): boolean =>
  layout.furniture.some(
    (f) => (f.kind === "wallDecor" || f.kind === "clock") && f.x === x && f.y === y,
  );

/** What a wall face shows: windows on the outer north wall, a lamp now and then inside. */
const faceKind = (x: number, y: number): FaceKind => {
  if (y === 0) return x % 3 === 1 ? "window" : "plain";
  return x % 5 === 2 ? "lamp" : "plain";
};

/**
 * One piece of room art: its frame, the pass it is drawn in (0 floors, caps and doors; 1 wall faces,
 * which reach into the row in front; 2 shadows on the floor) and its offset down in world px.
 */
export interface RoomPiece {
  frame: string;
  pass: 0 | 1 | 2;
  dy: number;
}

/** How far a face reaches into the row in front, in world px (half the art's 2x drop). */
const DROP = FACE_DROP / 2;

/**
 * The pieces drawn for one tile; empty for tiles the old art keeps (the belt) and outside the map. The
 * room layer draws every tile's pass 0, then every pass 1, then every pass 2, so a face covers the floor
 * row in front of it and the wall's shadow falls below the face.
 */
export const roomFrames = (layout: Layout, x: number, y: number): RoomPiece[] => {
  if (x < 0 || y < 0 || x >= layout.cols || y >= layout.rows) return [];
  if (isBelt(layout, x, y)) return [];
  const kind = layout.tiles[y * layout.cols + x];
  if (kind === TileKind.wall) {
    // A face only where people can stand in front of it: not over the belt leaving the map.
    if (!isWall(layout, x, y + 1) && !isBelt(layout, x, y + 1)) {
      const facing = facingRoom(layout, x, y + 1);
      const variant = String(Math.floor(roomNoise(x, y, 12) * FACE_VARIANTS));
      // Decor hangs on a plain stretch of wall: no window or lamp behind it.
      const look = hangsAt(layout, x, y) ? "plain" : faceKind(x, y);
      const frame = `room2:face:${WAINSCOT_OF[facing]}:${look}:${variant}`;
      return [{ frame, pass: 1, dy: 0 }];
    }
    const pieces: RoomPiece[] = [{ frame: "room2:cap", pass: 0, dy: 0 }];
    if (!isWall(layout, x - 1, y)) pieces.push({ frame: "room2:edge:left", pass: 0, dy: 0 });
    if (!isWall(layout, x + 1, y)) pieces.push({ frame: "room2:edge:right", pass: 0, dy: 0 });
    return pieces;
  }
  if (kind === TileKind.door) {
    const across = isWall(layout, x - 1, y) && isWall(layout, x + 1, y);
    return [{ frame: across ? "room2:door:across" : "room2:door:along", pass: 0, dy: 0 }];
  }
  const room = roomAt(layout, x, y) ?? "corridor";
  const pieces: RoomPiece[] = [{ frame: floorFrame(FLOOR_OF[room], x, y), pass: 0, dy: 0 }];
  // A face above covers this row's top: its shadow starts under the face.
  const under = y > 0 && layout.tiles[(y - 1) * layout.cols + x] === TileKind.wall;
  if (under) pieces.push({ frame: "room2:shade:top", pass: 2, dy: DROP });
  // Daylight below a window of the outer north wall (a wall with decor has none).
  if (under && y === 1 && faceKind(x, 0) === "window" && !hangsAt(layout, x, 0)) {
    pieces.push({ frame: "room2:light", pass: 2, dy: DROP });
  }
  // Inside its own tile, under the face above (which covers its top).
  if (isWall(layout, x - 1, y)) pieces.push({ frame: "room2:shade:left", pass: 0, dy: 0 });
  return pieces;
};
