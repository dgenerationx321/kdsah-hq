import type { Furniture, Rect } from "../layout/types.js";
import { AGENT_FRAME_NAMES, agentFrameName, agentImage, ROLES } from "./agents.js";
import { PROP_ART } from "./art.js";
import {
  SCREEN_STATES,
  chairBackImage,
  deskLaptopImage,
  deskMonitorsImage,
  plantImage,
} from "./furniture.js";
import {
  beltTile,
  bench,
  blank,
  costMeter,
  gateTile,
  mainSign,
  paint,
  rug,
  whiteboard,
  type PixelImage,
} from "./image.js";
import { BUBBLE_KINDS, bubbleImage } from "./bubbles.js";
import { COLORS, PROP_VARIANTS, SURFACES, VARIANTS } from "./palette.js";
import {
  doorImage,
  FACE_KINDS,
  FACE_VARIANTS,
  floorImage,
  floorShadeImage,
  furnitureShadowImage,
  windowLightImage,
  FLOOR_LOOKS,
  FLOOR_VARIANTS,
  WAINSCOTS,
  wallCapImage,
  wallEdgeImage,
  wallFaceImage,
  type Wainscot,
} from "./room-art.js";
import {
  bookshelfImage,
  chaiCounterImage,
  chartScreenImage,
  clockImage,
  fridgeImage,
  inboxDeskImage,
  lecternImage,
  meetingTableImage,
  noticeBoardImage,
  pictureImage,
  PROP_WIDTHS,
  rugImage,
  RUG_SIZES,
  serverRackImage,
  sofaImage,
  testBenchImage,
  waterCoolerImage,
  whiteboardImage,
} from "./room-props.js";

/** Every frame packed into one RGBA image (§1.16: one texture atlas), with each frame's rectangle. */
export interface Atlas {
  w: number;
  h: number;
  data: Uint8ClampedArray;
  frames: Record<string, Rect>;
}

const GUTTER = 1;
const WIDTH = 512;
const MAX_HEIGHT = 4096;

const nextPow2 = (n: number): number => 2 ** Math.ceil(Math.log2(Math.max(1, n)));

/**
 * Shelf packing, tallest first (ties by name, so the atlas is the same on every machine), into a 512 px
 * wide image whose height is rounded up to a power of two; a transparent gutter keeps frames from
 * bleeding into each other when scaled.
 */
export const packAtlas = (images: Readonly<Record<string, PixelImage>>): Atlas => {
  // Code-point order for ties, never the runtime's locale: the same atlas on every machine.
  const names = Object.keys(images).sort((a, b) => {
    const ia = images[a];
    const ib = images[b];
    return (
      (ib?.h ?? 0) - (ia?.h ?? 0) || (ib?.w ?? 0) - (ia?.w ?? 0) || (a < b ? -1 : a > b ? 1 : 0)
    );
  });
  const frames: Record<string, Rect> = {};
  let x = GUTTER;
  let y = GUTTER;
  let shelf = 0;
  for (const name of names) {
    const img = images[name];
    if (img === undefined) continue;
    if (img.w + 2 * GUTTER > WIDTH) throw new Error(`Frame ${name} is wider than the atlas`);
    if (x + img.w + GUTTER > WIDTH) {
      x = GUTTER;
      y += shelf + GUTTER;
      shelf = 0;
    }
    frames[name] = { x, y, w: img.w, h: img.h };
    x += img.w + GUTTER;
    shelf = Math.max(shelf, img.h);
  }
  const h = nextPow2(y + shelf + GUTTER);
  // WebGL guarantees at least 4096 px textures on every GPU HQ supports; stay under it.
  if (h > MAX_HEIGHT)
    throw new Error(`The atlas is ${String(h)} px tall, over ${String(MAX_HEIGHT)}`);
  const atlas = blank(WIDTH, h);
  for (const [name, r] of Object.entries(frames)) {
    const img = images[name];
    if (img === undefined) continue;
    for (let row = 0; row < img.h; row += 1) {
      const from = row * img.w * 4;
      atlas.data.set(img.data.subarray(from, from + img.w * 4), ((r.y + row) * WIDTH + r.x) * 4);
    }
  }
  return { w: WIDTH, h, data: atlas.data, frames };
};

/** Every image the office draws, by frame name. */
export const officeImages = (): Record<string, PixelImage> => {
  const images: Record<string, PixelImage> = {};
  for (const role of ROLES) {
    for (let v = 0; v < VARIANTS; v += 1) {
      for (const frame of AGENT_FRAME_NAMES) {
        images[agentFrameName(role, v, frame)] = agentImage(role, v, frame);
      }
    }
  }
  for (const [name, rows] of Object.entries(PROP_ART)) {
    const variants = PROP_VARIANTS[name];
    if (variants === undefined) {
      images[`prop:${name}`] = paint(rows);
      continue;
    }
    variants.forEach((swap, v) => {
      images[`prop:${name}:${String(v)}`] = paint(rows, { ...COLORS, ...swap });
    });
  }
  for (let v = 0; v < 2; v += 1) {
    images[`tile:belt:${String(v)}`] = beltTile(v);
    images[`prop:testBench:${String(v)}`] = bench(3, "lab", v);
  }
  for (const lamp of ["off", "amber", "green", "red"] as const) {
    images[`prop:gate:${lamp}`] = gateTile(lamp);
  }
  images["prop:whiteboard"] = whiteboard(4);
  images["prop:chaiCounter"] = bench(3, "chai", 0);
  images["prop:inboxDesk"] = bench(2, "inbox", 0);
  for (let v = 0; v < SURFACES.rugs.length; v += 1) {
    images[`prop:rug:5x2:${String(v)}`] = rug(5, 2, v);
    images[`prop:rug:5x1:${String(v)}`] = rug(5, 1, v);
  }
  images["prop:mainSign"] = mainSign();
  images["prop:costMeter:ok"] = costMeter(false);
  images["prop:costMeter:hot"] = costMeter(true);
  // The redesign's furniture (R1 art, drawn at half scale by the renderer, R3).
  for (const state of SCREEN_STATES) {
    images[`desk2:monitors:${state}`] = deskMonitorsImage(state);
    images[`desk2:laptop:${state}`] = deskLaptopImage(state);
  }
  images["chair2:back"] = chairBackImage();
  images["plant2:0"] = plantImage(0);
  images["plant2:1"] = plantImage(1);
  // Office v2 rooms (phase-4.md §8): walls in 3/4 view and a floor per room, drawn at half scale.
  for (const look of FLOOR_LOOKS) {
    for (let v = 0; v < FLOOR_VARIANTS; v += 1) {
      images[`room2:floor:${look}:${String(v)}`] = floorImage(look, v);
    }
  }
  for (const wainscot of Object.keys(WAINSCOTS) as Wainscot[]) {
    for (const kind of FACE_KINDS) {
      for (let v = 0; v < FACE_VARIANTS; v += 1) {
        images[`room2:face:${wainscot}:${kind}:${String(v)}`] = wallFaceImage(wainscot, kind, v);
      }
    }
  }
  images["room2:cap"] = wallCapImage();
  images["room2:edge:left"] = wallEdgeImage("left");
  images["room2:edge:right"] = wallEdgeImage("right");
  images["room2:door:across"] = doorImage(true);
  images["room2:door:along"] = doorImage(false);
  images["room2:shade:top"] = floorShadeImage("top");
  images["room2:shade:left"] = floorShadeImage("left");
  images["room2:shadow"] = furnitureShadowImage();
  for (const kind of BUBBLE_KINDS) images[`bubble2:${kind}`] = bubbleImage(kind);
  images["room2:light"] = windowLightImage();
  // Office v2 props (§8, V2), drawn at half scale.
  for (const n of PROP_WIDTHS.whiteboard)
    images[`prop2:whiteboard:${String(n)}`] = whiteboardImage(n);
  for (const n of PROP_WIDTHS.meetingTable)
    images[`prop2:meetingTable:${String(n)}`] = meetingTableImage(n);
  for (const n of PROP_WIDTHS.testBench) images[`prop2:testBench:${String(n)}`] = testBenchImage(n);
  for (const n of PROP_WIDTHS.chaiCounter)
    images[`prop2:chaiCounter:${String(n)}`] = chaiCounterImage(n);
  for (let v = 0; v < 2; v += 1) images[`prop2:serverRack:${String(v)}`] = serverRackImage(v);
  for (let v = 0; v < 3; v += 1) images[`prop2:shelf:${String(v)}`] = bookshelfImage(v);
  images["prop2:lectern"] = lecternImage();
  images["prop2:inboxDesk"] = inboxDeskImage();
  images["prop2:fridge"] = fridgeImage();
  images["prop2:waterCooler"] = waterCoolerImage();
  images["prop2:clock"] = clockImage();
  images["prop2:wallDecor:0"] = chartScreenImage();
  images["prop2:wallDecor:1"] = noticeBoardImage();
  for (let v = 0; v < 3; v += 1) images[`prop2:wallDecor:${String(v + 2)}`] = pictureImage(v);
  for (let v = 0; v < 2; v += 1) {
    for (const ends of ["", "L", "R", "LR"]) {
      images[`prop2:sofa:${String(v)}:${ends}`] = sofaImage(
        v,
        ends.includes("L"),
        ends.includes("R"),
      );
    }
  }
  for (const [w, h] of RUG_SIZES) {
    for (let v = 0; v < 3; v += 1)
      images[`prop2:rug:${String(w)}x${String(h)}:${String(v)}`] = rugImage(w, h, v);
  }
  return images;
};

/** The atlas frame a piece of furniture is drawn with (gates start with their lamp off). */
export const furnitureFrame = (f: Furniture): string => {
  const v = String(f.variant);
  switch (f.kind) {
    case "desk":
    case "chair":
    case "plant":
    case "shelf":
    case "sofa":
    case "serverRack":
    case "testBench":
      return `prop:${f.kind}:${v}`;
    case "rug":
      return `prop:rug:${String(f.w)}x${String(f.h)}:${v}`;
    case "gate":
      return "prop:gate:off";
    case "costMeter":
      return "prop:costMeter:ok";
    case "whiteboard":
    case "chaiCounter":
    case "inboxDesk":
    case "lectern":
    case "mainSign":
    case "clock":
      return `prop:${f.kind}`;
    // Office v2 kinds have only 2x art: the room layer draws them at half scale through `propPiece`.
    case "meetingTable":
      return `prop2:meetingTable:${String(f.w)}`;
    case "fridge":
    case "waterCooler":
      return `prop2:${f.kind}`;
    case "wallDecor":
      return `prop2:wallDecor:${v}`;
  }
};

/** The office atlas, built once at start (pure: the renderer uploads it as one texture). */
export const buildOfficeAtlas = (): Atlas => packAtlas(officeImages());
