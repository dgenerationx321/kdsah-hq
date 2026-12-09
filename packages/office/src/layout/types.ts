/** The office's tile grid (§1.15): what the generator produces and the renderer and paths read. */

/** One tile is 16 × 16 pixels at zoom 1. */
export const TILE = 16;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What a tile's floor is. Walls block; everything else is floor of some kind. */
export const TileKind = {
  void: 0,
  wall: 1,
  floor: 2,
  carpet: 3,
  tile: 4,
  wood: 5,
  door: 6,
  belt: 7,
} as const;
export type TileKind = (typeof TileKind)[keyof typeof TileKind];

/** The §1.15 rooms. */
export type RoomKind =
  | "warRoom"
  | "qaLab"
  | "securityRoom"
  | "reviewDesk"
  | "corridor"
  | "devFloor"
  | "userDesk"
  | "chaiLounge";

export interface Room {
  kind: RoomKind;
  /** The floor inside the walls. */
  rect: Rect;
}

export type FurnitureKind =
  | "desk"
  | "chair"
  | "plant"
  | "whiteboard"
  | "sofa"
  | "chaiCounter"
  | "shelf"
  | "testBench"
  | "serverRack"
  | "lectern"
  | "inboxDesk"
  | "rug"
  | "gate"
  | "mainSign"
  | "costMeter"
  | "clock"
  /** Office v2 (V2): the war room's meeting table, the lounge's fridge and water cooler. */
  | "meetingTable"
  | "fridge"
  | "waterCooler"
  /**
   * Decor hung on a wall tile (never walked on): 0 a chart screen, 1 a notice board, 2 to 4 pictures.
   */
  | "wallDecor";

export interface Furniture {
  kind: FurnitureKind;
  x: number;
  y: number;
  /** Which drawing of the kind (decor variety); 0 when the kind has one. */
  variant: number;
  /** Width and height in tiles (1 × 1 unless said). */
  w: number;
  h: number;
}

/** Where an agent works: the seat it stands on, and the desk in front of it (it faces up). */
export interface Desk {
  seat: Point;
  desk: Point;
}

/** Named places the office's life goes to (P3-11 walks agents there). */
export interface Spots {
  /** Just inside the front door: agents walk in and leave here. */
  door: Point;
  /** The front door tile itself (agents appear and leave through it). */
  frontDoor: Point;
  /** In front of the war-room whiteboard, two places (PRD ingested: the lead and PM meet here). */
  whiteboard: Point[];
  /** At the user's desk, by the inbox. */
  inbox: Point;
  /** The inbox desk tile (its red dot when something needs the user). */
  inboxDesk: Point;
  /** Places in the chai lounge for paused agents: sofa seats first, room for the whole team. */
  lounge: Point[];
  /** Beside each gate on the belt. */
  qaGate: Point;
  securityGate: Point;
  reviewGate: Point;
  /** Where the belt leaves for `main`. */
  main: Point;
}

export interface Layout {
  cols: number;
  rows: number;
  /** `TileKind` per tile, row by row. */
  tiles: Uint8Array;
  /** 1 where an agent may stand or walk, row by row. */
  walkable: Uint8Array;
  rooms: Room[];
  furniture: Furniture[];
  desks: Desk[];
  spots: Spots;
  /** The belt's tiles, in the order a parcel travels (from the dev floor to `main`). */
  belt: Point[];
}

export const indexOf = (layout: Pick<Layout, "cols">, p: Point): number => p.y * layout.cols + p.x;
