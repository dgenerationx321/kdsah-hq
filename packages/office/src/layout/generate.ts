import { createRng, type Rng } from "./rng.js";
import {
  TileKind,
  type Desk,
  type Furniture,
  type FurnitureKind,
  type Layout,
  type Point,
  type Rect,
  type Room,
  type RoomKind,
} from "./types.js";

/** The office's fixed measures (tiles). */
const GATE_ROOM_W = 6;
const TOP_H = 5;
const POD_W = 5;
const POD_H = 6;
const RIGHT_W = 7;
const USER_H = 4;
/** Desks come in pods of four; at least two pods, at most six (24 desks: 20 agents and the lead fit). */
const MIN_PODS = 2;
const MAX_PODS = 6;
const PODS_PER_ROW = 3;

/** Blocking furniture (an agent cannot stand on it); chairs, sofas, rugs, gates and wall decor do not. */
const BLOCKS: ReadonlySet<FurnitureKind> = new Set([
  "desk",
  "plant",
  "whiteboard",
  "chaiCounter",
  "shelf",
  "testBench",
  "serverRack",
  "lectern",
  "inboxDesk",
]);

export interface LayoutInput {
  /** The project id: the same id always gives the same office. */
  seed: string;
  /** How many desks the team needs (agents including the lead). */
  desks: number;
}

/**
 * The office for a project (§1.15): war room, QA lab, Security room and Review desk along the top; the PR
 * conveyor through the QA → Security → Review gates to `main` in the corridor below; the dev floor (pods
 * of four desks, as many as the team needs), the user's desk with its inbox and the chai lounge at the
 * bottom. Pure and deterministic: decor comes from a PRNG seeded with the project id.
 */
export const generateLayout = (input: LayoutInput): Layout => {
  const rng = createRng(input.seed);
  const pods = Math.min(MAX_PODS, Math.max(MIN_PODS, Math.ceil(Math.max(0, input.desks) / 4)));
  const podsPerRow = Math.min(pods, PODS_PER_ROW);
  const podRows = Math.ceil(pods / podsPerRow);
  // The top band needs 31 columns (a war room of at least eight); the dev floor widens to match.
  const devW = Math.max(podsPerRow * POD_W, 31 - 3 - RIGHT_W);
  const devH = podRows * POD_H + 1;
  const bottomH = Math.max(devH, USER_H + 1 + 5);
  const cols = devW + RIGHT_W + 3;
  const rows = 12 + bottomH;
  const warW = cols - 2 - 3 * (GATE_ROOM_W + 1);

  const tiles = new Uint8Array(cols * rows).fill(TileKind.wall);
  const rooms: Room[] = [];
  const furniture: Furniture[] = [];
  const at = (x: number, y: number): number => y * cols + x;
  const setTile = (x: number, y: number, kind: TileKind): void => {
    tiles[at(x, y)] = kind;
  };
  const room = (kind: RoomKind, rect: Rect, floor: TileKind): Room => {
    for (let y = rect.y; y < rect.y + rect.h; y += 1) {
      for (let x = rect.x; x < rect.x + rect.w; x += 1) setTile(x, y, floor);
    }
    const r = { kind, rect };
    rooms.push(r);
    return r;
  };
  const put = (kind: FurnitureKind, x: number, y: number, variant = 0, w = 1, h = 1): void => {
    furniture.push({ kind, x, y, variant, w, h });
  };
  const center = (r: Rect): number => r.x + Math.floor(r.w / 2);

  // Top band.
  const war = room("warRoom", { x: 1, y: 1, w: warW, h: TOP_H }, TileKind.carpet);
  const gateX = (i: number): number => warW + 2 + i * (GATE_ROOM_W + 1);
  const qa = room("qaLab", { x: gateX(0), y: 1, w: GATE_ROOM_W, h: TOP_H }, TileKind.tile);
  const sec = room("securityRoom", { x: gateX(1), y: 1, w: GATE_ROOM_W, h: TOP_H }, TileKind.tile);
  const rev = room("reviewDesk", { x: gateX(2), y: 1, w: GATE_ROOM_W, h: TOP_H }, TileKind.wood);
  // The corridor and its belt.
  const corridor = room("corridor", { x: 1, y: 7, w: cols - 2, h: 3 }, TileKind.floor);
  const beltY = corridor.rect.y + 1;
  // Bottom band.
  const dev = room("devFloor", { x: 1, y: 11, w: devW, h: bottomH }, TileKind.wood);
  const rightX = devW + 2;
  const user = room("userDesk", { x: rightX, y: 11, w: RIGHT_W, h: USER_H }, TileKind.carpet);
  const lounge = room(
    "chaiLounge",
    { x: rightX, y: 11 + USER_H + 1, w: RIGHT_W, h: bottomH - USER_H - 1 },
    TileKind.wood,
  );

  // Doors: each top room opens to the corridor; the corridor to the dev floor (two openings) and to the
  // user's desk; the dev floor to the user's desk; the user's desk to the lounge; the front door.
  for (const r of [war, qa, sec, rev]) setTile(center(r.rect), 6, TileKind.door);
  setTile(dev.rect.x + 1, 10, TileKind.door);
  setTile(dev.rect.x + devW - 2, 10, TileKind.door);
  setTile(center(user.rect), 10, TileKind.door);
  setTile(rightX - 1, user.rect.y + 1, TileKind.door);
  setTile(center(lounge.rect), user.rect.y + USER_H, TileKind.door);
  const frontX = dev.rect.x + Math.floor(devW / 2);
  setTile(frontX, rows - 1, TileKind.door);

  // The belt: from the dev floor's side of the corridor, out through the east wall to `main`.
  const belt: Point[] = [];
  for (let x = 2; x < cols; x += 1) {
    setTile(x, beltY, TileKind.belt);
    belt.push({ x, y: beltY });
  }
  const gateAt = (r: Room, variant: number): Point => {
    const x = center(r.rect);
    put("gate", x, beltY, variant);
    return { x, y: beltY + 1 };
  };
  const qaGate = gateAt(qa, 0);
  const securityGate = gateAt(sec, 1);
  const reviewGate = gateAt(rev, 2);
  put("mainSign", cols - 1, corridor.rect.y);

  // War room: the whiteboard on the north wall, a rug, plants in the free corners.
  const boardW = Math.min(4, warW - 2);
  put("whiteboard", war.rect.x + 1, war.rect.y, 0, boardW, 1);
  put("rug", war.rect.x + 1, war.rect.y + 2, rng.int(3), Math.min(5, warW - 2), 2);
  decorCorners(rng, war.rect, [{ x: center(war.rect), y: war.rect.y + war.rect.h - 1 }], put, {
    skipTopLeft: true,
  });
  // The gate rooms.
  put("testBench", qa.rect.x + 1, qa.rect.y, rng.int(2), 3, 1);
  put("serverRack", sec.rect.x + 1, sec.rect.y, 0);
  put("serverRack", sec.rect.x + 2, sec.rect.y, 1);
  put("lectern", center(rev.rect), rev.rect.y + 1, 0);
  put("shelf", rev.rect.x, rev.rect.y, rng.int(3));
  // User's desk and inbox.
  put("inboxDesk", user.rect.x + 2, user.rect.y + 1, 0, 2, 1);
  const inbox = { x: user.rect.x + 2, y: user.rect.y + 2 };
  put("plant", user.rect.x + user.rect.w - 1, user.rect.y, rng.int(3));
  // Chai lounge: the counter, a rug, sofa seats along the south wall, a clock on the north wall.
  // Right of the door from the user's desk (the tile below a door stays free).
  put("chaiCounter", lounge.rect.x + lounge.rect.w - 3, lounge.rect.y, 0, 3, 1);
  put("clock", lounge.rect.x + 1, lounge.rect.y - 1);
  const seatY = lounge.rect.y + lounge.rect.h - 1;
  const loungeSeats: Point[] = [];
  for (let x = lounge.rect.x + 1; x < lounge.rect.x + lounge.rect.w - 1; x += 1) {
    put("sofa", x, seatY, rng.int(2));
    loungeSeats.push({ x, y: seatY });
  }
  put("rug", lounge.rect.x + 1, lounge.rect.y + 2, rng.int(3), lounge.rect.w - 2, 1);
  // Dev floor: pods of four desks (seats face up at their desks), the wall cost meter, plants.
  const desks: Desk[] = [];
  const podsLeft = dev.rect.x + Math.floor((devW - podsPerRow * POD_W) / 2);
  for (let p = 0; p < pods; p += 1) {
    const px = podsLeft + (p % podsPerRow) * POD_W;
    const py = dev.rect.y + Math.floor(p / podsPerRow) * POD_H;
    const variant = rng.int(3);
    for (const [dx, dy] of [
      [1, 1],
      [3, 1],
      [1, 4],
      [3, 4],
    ] as const) {
      const desk = { x: px + dx, y: py + dy };
      const seat = { x: desk.x, y: desk.y + 1 };
      put("desk", desk.x, desk.y, variant);
      put("chair", seat.x, seat.y, variant);
      desks.push({ desk, seat });
    }
  }
  put("costMeter", dev.rect.x + Math.floor(devW / 2) - 3, 10);
  decorCorners(rng, dev.rect, [{ x: frontX, y: rows - 2 }], put, { onlyBottom: true });

  // Walkable: every floor tile not under blocking furniture.
  const walkable = new Uint8Array(cols * rows);
  for (let i = 0; i < tiles.length; i += 1) {
    walkable[i] = tiles[i] === TileKind.wall || tiles[i] === TileKind.void ? 0 : 1;
  }
  // The belt's last tile is in the east wall: parcels leave there, people do not.
  walkable[at(cols - 1, beltY)] = 0;
  for (const f of furniture) {
    if (!BLOCKS.has(f.kind)) continue;
    for (let y = f.y; y < f.y + f.h; y += 1) {
      for (let x = f.x; x < f.x + f.w; x += 1) walkable[at(x, y)] = 0;
    }
  }

  return {
    cols,
    rows,
    tiles,
    walkable,
    rooms,
    furniture,
    desks,
    spots: {
      door: { x: frontX, y: rows - 2 },
      whiteboard: { x: war.rect.x + 1, y: war.rect.y + 1 },
      inbox,
      lounge: loungeSeats,
      qaGate,
      securityGate,
      reviewGate,
      main: { x: cols - 2, y: beltY + 1 },
    },
    belt,
  };
};

/**
 * Plants in some of a room's corners (chosen by the seed), never on a tile in `keepClear` or next to a
 * door, so every path stays open.
 */
const decorCorners = (
  rng: Rng,
  r: Rect,
  keepClear: Point[],
  put: (kind: FurnitureKind, x: number, y: number, variant?: number) => void,
  options: { skipTopLeft?: boolean; onlyBottom?: boolean } = {},
): void => {
  const corners: Point[] = [
    ...(options.onlyBottom === true
      ? []
      : [
          ...(options.skipTopLeft === true ? [] : [{ x: r.x, y: r.y }]),
          { x: r.x + r.w - 1, y: r.y },
        ]),
    { x: r.x, y: r.y + r.h - 1 },
    { x: r.x + r.w - 1, y: r.y + r.h - 1 },
  ];
  for (const c of corners) {
    if (keepClear.some((k) => Math.abs(k.x - c.x) + Math.abs(k.y - c.y) <= 1)) continue;
    if (rng.next() < 0.6) put("plant", c.x, c.y, rng.int(3));
  }
};
