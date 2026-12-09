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
/** The office is always this wide (the top band's rooms); the dev floor fits three pods across it. */
const COLS = 31;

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
  "meetingTable",
  "fridge",
  "waterCooler",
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
 * bottom. Pure and deterministic: decor comes from PRNG streams seeded with the project id (one per
 * area, so growing the team never changes the decor elsewhere), and desks only ever append: the first k
 * desks are the same for every team size.
 */
export const generateLayout = (input: LayoutInput): Layout => {
  const stream = (area: string): Rng => createRng(`${input.seed}:${area}`);
  const wanted = Number.isFinite(input.desks) ? Math.max(0, Math.floor(input.desks)) : 0;
  const pods = Math.min(MAX_PODS, Math.max(MIN_PODS, Math.ceil(wanted / 4)));
  const podRows = Math.ceil(pods / PODS_PER_ROW);
  const cols = COLS;
  const devW = cols - 3 - RIGHT_W;
  const devH = podRows * POD_H + 1;
  const bottomH = Math.max(devH, USER_H + 1 + 5);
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
  const loungeDoor = { x: center(lounge.rect), y: user.rect.y + USER_H };
  setTile(loungeDoor.x, loungeDoor.y, TileKind.door);
  const frontX = dev.rect.x + Math.floor(devW / 2);
  setTile(frontX, rows - 1, TileKind.door);

  // The belt: from the dev floor's side of the corridor, out through the east wall to `main`. People
  // walk beside it (the corridor's other rows), never along it.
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

  // Dev floor: pods of four desks on a fixed grid (seats face up at their desks), so hiring one more
  // agent adds desks and never moves the ones in use.
  const desks: Desk[] = [];
  const seats = new Set<number>();
  const podsLeft = dev.rect.x + Math.floor((devW - PODS_PER_ROW * POD_W) / 2);
  for (let p = 0; p < pods; p += 1) {
    const px = podsLeft + (p % PODS_PER_ROW) * POD_W;
    const py = dev.rect.y + Math.floor(p / PODS_PER_ROW) * POD_H;
    const variant = stream(`pod:${String(p)}`).int(3);
    for (const [dx, dy] of [
      [1, 1],
      [3, 1],
      [1, 4],
      [3, 4],
    ] as const) {
      const desk = { x: px + dx, y: py + dy };
      const seat = { x: desk.x, y: desk.y + 1 };
      // Two tiles wide (the redesign's desks, R3): the pod's two desks meet as one long shared desk.
      put("desk", desk.x, desk.y, variant, 2, 1);
      put("chair", seat.x, seat.y, variant);
      desks.push({ desk, seat });
      seats.add(at(seat.x, seat.y));
    }
  }
  put("costMeter", dev.rect.x + Math.floor(devW / 2) - 3, 10);
  // Pictures along the dev floor's north wall (Office v2), clear of its doors and the cost meter.
  for (const [dx, v] of [
    [4, 2],
    [12, 3],
    [16, 4],
  ] as const) {
    if (dx < devW - 2) put("wallDecor", dev.rect.x + dx, 10, v);
  }

  // Named spots, set before decor so no plant ever stands on or beside one.
  const whiteboard = [
    { x: war.rect.x + 1, y: war.rect.y + 1 },
    { x: war.rect.x + 3, y: war.rect.y + 1 },
  ];
  const inbox = { x: user.rect.x + 2, y: user.rect.y + 2 };
  const door = { x: frontX, y: rows - 2 };
  const main = { x: cols - 2, y: beltY + 1 };
  const keep = new Set<number>([
    ...seats,
    ...[...whiteboard, inbox, door, main, qaGate, securityGate, reviewGate].map((p) =>
      at(p.x, p.y),
    ),
  ]);
  /** A corner a plant may take: not a spot or seat, and not beside a door, a spot or a seat. */
  const clear = (c: Point): boolean =>
    [
      c,
      { x: c.x + 1, y: c.y },
      { x: c.x - 1, y: c.y },
      { x: c.x, y: c.y + 1 },
      { x: c.x, y: c.y - 1 },
    ].every(
      (p) =>
        p.x < 0 ||
        p.y < 0 ||
        p.x >= cols ||
        p.y >= rows ||
        (tiles[at(p.x, p.y)] !== TileKind.door && !keep.has(at(p.x, p.y))),
    );

  // War room: the whiteboard on the north wall, a meeting table (four wide, leaving the door's side free
  // so the way to the whiteboard stays open), a chart screen on the wall, plants in free corners.
  put("whiteboard", war.rect.x + 1, war.rect.y, 0, Math.min(4, warW - 2), 1);
  const warDecor = stream("war");
  warDecor.int(3); // the old rug's draw, kept so the corners' plants stay where they were
  put("meetingTable", war.rect.x + 1, war.rect.y + 2, 0, Math.min(4, warW - 4), 2);
  put("wallDecor", war.rect.x + warW - 2, war.rect.y - 1, 0);
  decorCorners(warDecor, war.rect, clear, put, { skipTopLeft: true });
  // The gate rooms.
  const gateDecor = stream("gates");
  put("testBench", qa.rect.x + 1, qa.rect.y, gateDecor.int(2), 3, 1);
  put("serverRack", sec.rect.x + 1, sec.rect.y, 0);
  put("serverRack", sec.rect.x + 2, sec.rect.y, 1);
  put("lectern", center(rev.rect), rev.rect.y + 1, 0);
  put("shelf", rev.rect.x, rev.rect.y, gateDecor.int(3));
  // Wall decor over the gate rooms (Office v2): a notice board in QA, pictures in Security and Review.
  put("wallDecor", qa.rect.x + qa.rect.w - 1, 0, 1);
  put("wallDecor", sec.rect.x + sec.rect.w - 2, 0, 2);
  put("wallDecor", center(rev.rect) - 1, 0, 3);
  // User's desk and inbox.
  put("inboxDesk", user.rect.x + 2, user.rect.y + 1, 0, 2, 1);
  put("plant", user.rect.x + user.rect.w - 1, user.rect.y, stream("user").int(3));
  put("wallDecor", user.rect.x + user.rect.w - 2, user.rect.y - 1, 4);
  // Chai lounge: the counter right of the door (the tile below a door stays free), a clock on the north
  // wall, sofa seats along the south wall, a rug.
  const loungeDecor = stream("lounge");
  put("chaiCounter", lounge.rect.x + lounge.rect.w - 3, lounge.rect.y, 0, 3, 1);
  put("clock", lounge.rect.x + 1, lounge.rect.y - 1);
  // A fridge and a water cooler left of the door's free tile (Office v2), a picture on the wall.
  if (loungeDoor.x - lounge.rect.x >= 3) {
    put("fridge", lounge.rect.x, lounge.rect.y, 0);
    put("waterCooler", lounge.rect.x + 1, lounge.rect.y, 0);
  }
  put("wallDecor", lounge.rect.x + lounge.rect.w - 2, lounge.rect.y - 1, 2);
  const seatY = lounge.rect.y + lounge.rect.h - 1;
  const sofaSeats: Point[] = [];
  for (let x = lounge.rect.x + 1; x < lounge.rect.x + lounge.rect.w - 1; x += 1) {
    put("sofa", x, seatY, loungeDecor.int(2));
    sofaSeats.push({ x, y: seatY });
  }
  put("rug", lounge.rect.x + 1, lounge.rect.y + 2, loungeDecor.int(3), lounge.rect.w - 2, 1);
  // Dev floor plants (bottom corners only, from their own stream).
  decorCorners(stream("dev"), dev.rect, clear, put, { onlyBottom: true });

  // Walkable: every floor tile not under blocking furniture; never the belt.
  const walkable = new Uint8Array(cols * rows);
  for (let i = 0; i < tiles.length; i += 1) {
    const t = tiles[i];
    walkable[i] = t === TileKind.wall || t === TileKind.void || t === TileKind.belt ? 0 : 1;
  }
  for (const f of furniture) {
    if (!BLOCKS.has(f.kind)) continue;
    for (let y = f.y; y < f.y + f.h; y += 1) {
      for (let x = f.x; x < f.x + f.w; x += 1) walkable[at(x, y)] = 0;
    }
  }

  // Where paused agents go (§2.1 `paused`: the chai lounge): the sofa seats first, then every other
  // free lounge tile from the back, never the tile inside the door. Room for the whole team.
  const loungeSpots: Point[] = [...sofaSeats];
  for (let y = seatY; y >= lounge.rect.y; y -= 1) {
    for (let x = lounge.rect.x; x < lounge.rect.x + lounge.rect.w; x += 1) {
      if (walkable[at(x, y)] !== 1) continue;
      if (x === loungeDoor.x && y === lounge.rect.y) continue;
      if (loungeSpots.some((s) => s.x === x && s.y === y)) continue;
      loungeSpots.push({ x, y });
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
      door,
      frontDoor: { x: frontX, y: rows - 1 },
      whiteboard,
      inbox,
      inboxDesk: { x: user.rect.x + 2, y: user.rect.y + 1 },
      lounge: loungeSpots,
      qaGate,
      securityGate,
      reviewGate,
      main,
    },
    belt,
  };
};

/** Plants in some of a room's corners (chosen by the seed), only where `clear` allows. */
const decorCorners = (
  rng: Rng,
  r: Rect,
  clear: (p: Point) => boolean,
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
    // Both draws happen for every corner, so a corner that is not clear never shifts the others.
    const roll = rng.next();
    const variant = rng.int(3);
    if (clear(c) && roll < 0.6) put("plant", c.x, c.y, variant);
  }
};
