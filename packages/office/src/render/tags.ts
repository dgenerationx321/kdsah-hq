import { Container, Rectangle, Sprite, Texture, type Point as PixiPoint } from "pixi.js";
import type { RoomKind } from "../layout/types.js";
import { ROOM_ICONS, TAG_LOOK, type TagStatus } from "./plan.js";

/**
 * Name tags over the people and labels on the rooms (the redesign, R3b), drawn in screen space (not
 * scaled with the world, so text stays crisp at any zoom) and moved to follow the world each frame.
 *
 * Every tag and label is drawn once with the browser's own text (so Hindi shapes correctly) into ONE
 * texture, at twice its size for crisp text: a software GPU pays for every texture a frame samples
 * (§1.16), and 20 tags as 20 texts would be 20 textures. The texture is redrawn only when a name, a
 * status or a label changes.
 */

const INK = "#1b1f3a";
const TEXT = "#f6f0e4";
const ACCENT = "#f2a53a";
const SCALE = 2;
const TAG_H = 15;
const ROOM_H = 18;
const GAP = 2;

export interface TagLayer {
  readonly container: Container;
  /** An agent's tag: its name and status. */
  setTag(id: string, name: string, status: TagStatus): void;
  removeTag(id: string): void;
  /** Moves an agent's tag to a screen point (the top centre of its head); hidden when undefined. */
  placeTag(id: string, at: PixiPoint | undefined): void;
  /** Room labels: text per room. */
  setRooms(labels: readonly { kind: RoomKind; text: string }[]): void;
  /** Moves a room's label so its centre is at a screen point. */
  placeRoom(kind: RoomKind, at: PixiPoint): void;
  /** Each room label's centre on the canvas (CSS px), for tests and pointing. */
  roomCentres(): Partial<Record<RoomKind, { x: number; y: number }>>;
  destroy(): void;
}

const hex = (n: number): string => `#${n.toString(16).padStart(6, "0")}`;

interface Piece {
  key: string;
  draw: (ctx: CanvasRenderingContext2D, x: number, y: number) => void;
  w: number;
  h: number;
}

export const createTagLayer = (opts: {
  fontFamily: string;
  onRoom?: (kind: RoomKind) => void;
}): TagLayer => {
  const container = new Container({ label: "office-tags" });
  const roomsLayer = new Container({ label: "office-room-labels" });
  const tagsLayer = new Container({ label: "office-name-tags", eventMode: "none" });
  container.addChild(roomsLayer, tagsLayer);
  const measure = document.createElement("canvas").getContext("2d");
  if (measure === null) throw new Error("This browser cannot draw to a canvas");
  const font = (size: number, weight: number): string =>
    `${String(weight)} ${String(size * SCALE)}px ${opts.fontFamily}`;
  const width = (text: string, size: number, weight: number): number => {
    measure.font = font(size, weight);
    return Math.ceil(measure.measureText(text).width / SCALE);
  };

  const tagState = new Map<string, { name: string; status: TagStatus }>();
  const roomState = new Map<RoomKind, string>();
  const tagSprites = new Map<string, Sprite>();
  const roomSprites = new Map<RoomKind, Sprite>();
  let base: Texture | undefined;
  let frames = new Map<string, Texture>();
  let dirty = false;

  const tagPiece = (id: string, name: string, status: TagStatus): Piece => {
    const look = TAG_LOOK[status];
    const gw = width(look.glyph, 10, 600);
    const nw = width(name, 10, 500);
    const w = 4 + gw + 3 + nw + 4;
    return {
      key: `tag:${id}`,
      w,
      h: TAG_H,
      draw: (ctx, x, y) => {
        ctx.fillStyle = INK;
        ctx.globalAlpha = 0.86;
        ctx.beginPath();
        ctx.roundRect(x, y, w * SCALE, TAG_H * SCALE, 3 * SCALE);
        ctx.fill();
        ctx.globalAlpha = 1;
        // A thin edge in the status colour; the glyph carries the status too, never colour alone.
        ctx.fillStyle = hex(look.color);
        ctx.fillRect(x + SCALE, y + (TAG_H - 2) * SCALE, (w - 2) * SCALE, 2 * SCALE);
        ctx.textBaseline = "middle";
        ctx.font = font(10, 600);
        ctx.fillText(look.glyph, x + 4 * SCALE, y + 7 * SCALE);
        ctx.fillStyle = TEXT;
        ctx.font = font(10, 500);
        ctx.fillText(name, x + (4 + gw + 3) * SCALE, y + 7 * SCALE);
      },
    };
  };

  const roomPiece = (kind: RoomKind, text: string): Piece => {
    const icon = (ROOM_ICONS as Partial<Record<RoomKind, readonly string[]>>)[kind];
    const iconW = icon === undefined ? 0 : 7 + 4;
    const w = width(text, 11, 600) + 12 + iconW;
    return {
      key: `room:${kind}`,
      w,
      h: ROOM_H,
      draw: (ctx, x, y) => {
        ctx.fillStyle = INK;
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        ctx.roundRect(x, y, w * SCALE, ROOM_H * SCALE, 3 * SCALE);
        ctx.fill();
        ctx.globalAlpha = 0.7;
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = SCALE;
        ctx.stroke();
        ctx.globalAlpha = 1;
        // The room's pixel icon, then its name (the icon never stands alone: the name says it too).
        if (icon !== undefined) {
          ctx.fillStyle = ACCENT;
          icon.forEach((row, iy) => {
            for (let ix = 0; ix < row.length; ix += 1) {
              if (row[ix] === "#") {
                ctx.fillRect(x + (6 + ix) * SCALE, y + (5 + iy) * SCALE, SCALE, SCALE);
              }
            }
          });
        }
        ctx.fillStyle = TEXT;
        ctx.textBaseline = "middle";
        ctx.font = font(11, 600);
        ctx.fillText(text, x + (6 + iconW) * SCALE, y + 9 * SCALE);
      },
    };
  };

  /** Each room label's centre as last asked (screen px), and its painted width (CSS px). */
  const roomAnchor = new Map<RoomKind, { x: number; y: number }>();
  const roomWidth = new Map<RoomKind, number>();
  /**
   * Puts a room label centred on its anchor, never above the canvas's top edge (the top rooms' wall
   * lies at the office's very top).
   */
  const positionRoom = (kind: RoomKind): void => {
    const at = roomAnchor.get(kind);
    const s = roomSprites.get(kind);
    if (at === undefined || s === undefined) return;
    const w = roomWidth.get(kind) ?? 0;
    const y = Math.max(at.y, ROOM_H / 2 + 2);
    s.position.set(Math.round(at.x - w / 2), Math.round(y - ROOM_H / 2));
    declutter();
  };

  /**
   * Zoomed far out the pills (a fixed size on screen) would overlap: a pill that would cover one placed
   * before it is hidden until there is room again (Office v2, V4). Rooms keep their order.
   */
  const declutter = (): void => {
    const shown: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (const [kind, sprite] of roomSprites) {
      // Not placed yet (no room of that kind in this layout): not on show, never in the way.
      if (!roomAnchor.has(kind)) {
        sprite.visible = false;
        continue;
      }
      const w = roomWidth.get(kind) ?? 0;
      const box = {
        x0: sprite.x - 2,
        y0: sprite.y - 2,
        x1: sprite.x + w + 2,
        y1: sprite.y + ROOM_H + 2,
      };
      const clash = shown.some(
        (b) => box.x0 < b.x1 && b.x0 < box.x1 && box.y0 < b.y1 && b.y0 < box.y1,
      );
      sprite.visible = !clash;
      if (!clash) shown.push(box);
    }
  };

  /** The one canvas and texture, kept while their size fits (a repaint then only re-uploads it). */
  let canvas: HTMLCanvasElement | undefined;

  /** Draws every tag and label into the one texture and points each sprite at its piece. */
  const repaint = (): void => {
    dirty = false;
    const pieces: Piece[] = [
      ...[...roomState].map(([kind, text]) => roomPiece(kind, text)),
      ...[...tagState].map(([id, t]) => tagPiece(id, t.name, t.status)),
    ];
    for (const t of frames.values()) t.destroy(false);
    frames = new Map();
    if (pieces.length === 0) return;
    const w = Math.max(...pieces.map((p) => p.w)) * SCALE + GAP;
    const h = pieces.reduce((sum, p) => sum + (p.h * SCALE + GAP), 0);
    // A new canvas (and texture) only when the old one is too small; otherwise drawn over in place.
    if (canvas === undefined || base === undefined || canvas.width < w || canvas.height < h) {
      base?.destroy(true);
      canvas = document.createElement("canvas");
      // Room to grow: a status change rarely needs a new texture.
      canvas.width = Math.ceil(w * 1.25);
      canvas.height = Math.ceil(h * 1.25);
      base = Texture.from(canvas);
      base.source.autoGenerateMipmaps = false;
    }
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("This browser cannot draw to a canvas");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const at = new Map<string, number>();
    let y = 0;
    for (const p of pieces) {
      p.draw(ctx, 0, y);
      at.set(p.key, y);
      y += p.h * SCALE + GAP;
    }
    base.source.update();
    for (const p of pieces) {
      frames.set(
        p.key,
        new Texture({
          source: base.source,
          frame: new Rectangle(0, at.get(p.key) ?? 0, p.w * SCALE, p.h * SCALE),
        }),
      );
    }
    for (const [id, s] of tagSprites) s.texture = frames.get(`tag:${id}`) ?? Texture.EMPTY;
    for (const [kind, s] of roomSprites) s.texture = frames.get(`room:${kind}`) ?? Texture.EMPTY;
    // Widths change with the font (a web font arriving, another language): centre the labels again.
    for (const p of pieces) {
      if (p.key.startsWith("room:")) roomWidth.set(p.key.slice(5) as RoomKind, p.w);
    }
    for (const kind of roomSprites.keys()) positionRoom(kind);
  };

  /** Repaints at most once per frame, however many tags changed. */
  const later = (): void => {
    if (dirty) return;
    dirty = true;
    queueMicrotask(() => {
      if (dirty) repaint();
    });
  };

  // The UI's web font may load after the first paint: draw again with it once it is there.
  const refont = (): void => {
    if (tagState.size + roomState.size > 0) later();
  };
  document.fonts.addEventListener("loadingdone", refont);
  void document.fonts.ready.then(refont);

  return {
    container,
    setTag(id, name, status) {
      const was = tagState.get(id);
      if (was?.name === name && was.status === status) return;
      tagState.set(id, { name, status });
      if (!tagSprites.has(id)) {
        const s = new Sprite({ eventMode: "none" });
        s.scale.set(1 / SCALE);
        // Anchored at its bottom centre: it sits on top of the head.
        s.anchor.set(0.5, 1);
        tagsLayer.addChild(s);
        tagSprites.set(id, s);
      }
      later();
    },
    removeTag(id) {
      tagState.delete(id);
      tagSprites.get(id)?.destroy();
      tagSprites.delete(id);
      later();
    },
    placeTag(id, at) {
      const s = tagSprites.get(id);
      if (s === undefined) return;
      s.visible = at !== undefined;
      if (at !== undefined) s.position.set(Math.round(at.x), Math.round(at.y));
    },
    setRooms(labels) {
      const wanted = new Set(labels.map((l) => l.kind));
      for (const [kind, s] of roomSprites) {
        if (wanted.has(kind)) continue;
        s.destroy();
        roomSprites.delete(kind);
        roomState.delete(kind);
        roomAnchor.delete(kind);
        roomWidth.delete(kind);
      }
      for (const { kind, text } of labels) {
        if (roomState.get(kind) !== text) roomWidth.delete(kind);
        roomState.set(kind, text);
        if (roomSprites.has(kind)) continue;
        const s = new Sprite();
        s.scale.set(1 / SCALE);
        if (opts.onRoom !== undefined) {
          const open = opts.onRoom;
          s.eventMode = "static";
          s.cursor = "pointer";
          s.on("pointertap", () => {
            open(kind);
          });
        }
        roomsLayer.addChild(s);
        roomSprites.set(kind, s);
      }
      later();
    },
    placeRoom(kind, at) {
      roomAnchor.set(kind, { x: at.x, y: at.y });
      if (!roomWidth.has(kind)) {
        const text = roomState.get(kind);
        if (text !== undefined) roomWidth.set(kind, roomPiece(kind, text).w);
      }
      positionRoom(kind);
    },
    roomCentres() {
      return Object.fromEntries(
        // Only labels on show (a hidden one cannot be pointed at).
        [...roomSprites]
          .filter(([, s]) => s.visible)
          .map(([kind, s]) => {
            const b = s.getBounds();
            return [kind, { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }];
          }),
      );
    },
    destroy() {
      document.fonts.removeEventListener("loadingdone", refont);
      dirty = false;
      for (const t of frames.values()) t.destroy(false);
      frames.clear();
      base?.destroy(true);
      container.destroy({ children: true });
      tagSprites.clear();
      roomSprites.clear();
    },
  };
};
