// PixiJS compiles shaders with `new Function` unless this polyfill is loaded first; the UI's CSP allows no
// eval (ADR 0046), so it comes before anything else from pixi.js.
import "pixi.js/unsafe-eval";
import {
  Application,
  Container,
  CullerPlugin,
  extensions,
  Graphics,
  Point as PixiPoint,
  Sprite,
} from "pixi.js";
import type { AgentStatus } from "@kdsah-hq/shared";
import { generateLayout } from "../layout/generate.js";
import { TILE, type Layout, type Point, type RoomKind } from "../layout/types.js";
import { createPathfinder, type Pathfinder } from "../path/pathfinder.js";
import type { PathWorker } from "../path/protocol.js";
import { buildOfficeAtlas } from "../sprites/atlas.js";
import type { Cue, Scene } from "../life/director.js";
import { createLife, type Life, type LifeSummary } from "./life.js";
import { createAvatarTextures } from "./avatars.js";
import {
  ART_SCALE,
  adaptResolution,
  POSE_OF,
  assignDesks,
  LABELLED_ROOMS,
  deskKindOf,
  tagStatusOf,
  fitZoom,
  personAt,
  type OfficeFrame,
  walkAt,
  type OfficeAgent,
} from "./plan.js";
import { buildStaticLayer } from "./static-layer.js";
import { createTagLayer } from "./tags.js";
import { createTextures, type OfficeTextures } from "./textures.js";

extensions.add(CullerPlugin);

export interface OfficeOptions {
  /** The element the canvas fills (it follows the element's size). */
  host: HTMLElement;
  /** The project id: the same project always gets the same office. */
  seed: string;
  team: readonly OfficeAgent[];
  /** The page's background (a theme token's value). */
  background: string;
  reducedMotion: boolean;
  /** The A* worker; without one, paths are found on the page's thread. */
  createWorker?: () => PathWorker;
  /** An agent was clicked (agents are clickable only when this is given). */
  onSelect?: (agentId: string) => void;
  /** The pointer moved onto an agent, or off it (undefined). */
  onHover?: (agentId: string | undefined) => void;
  /** The font for name tags and room labels (the UI's font token). */
  fontFamily?: string;
  /** Each room's label in the user's language (R3b); rooms without one have none. */
  roomLabels?: Partial<Record<RoomKind, string>>;
  /** A room's label was clicked (its screen opens). */
  onRoom?: (kind: RoomKind) => void;
}

export interface OfficeStats {
  fps: number;
  /** The frame rate cap now: 60 while something moves, 30 when idle (§1.16). */
  maxFps: number;
  running: boolean;
  agents: number;
  walking: number;
  /** What the office's life shows now. */
  scene: LifeSummary;
  /** How dark the night shade is now (0 by day). */
  shade: number;
  /** The selected agent's id, if any (its ring is shown). */
  selected: string | undefined;
  /** Each agent's frame now (R4: whether it types, waves, celebrates...). */
  frames: Record<string, string>;
  /** Each visible agent's centre, in CSS pixels from the canvas's top-left (to point at it). */
  points: Record<string, { x: number; y: number }>;
  /** Each room label's centre, in CSS pixels (R3b). */
  rooms: Partial<Record<RoomKind, { x: number; y: number }>>;
  /** How far the view is zoomed in from the fitted office (1 = fitted). */
  zoom: number;
  /** The resolution the office draws with now (lower than the device's when it cannot keep up). */
  resolution: number;
}

export interface OfficeHandle {
  readonly layout: Layout;
  /** Who is in the office: newcomers take a free desk, leavers free theirs; nobody else moves. */
  setTeam(team: readonly OfficeAgent[]): void;
  /**
   * Walks an agent to a tile (instantly with reduced motion); resolves when it arrives, or when a later
   * walk, place or reduced motion takes over (the agent then is where that put it).
   */
  walk(agentId: string, to: Point): Promise<void>;
  /** Puts an agent on a tile with a frame, at once. */
  place(agentId: string, to: Point, frame?: OfficeFrame): void;
  /** The seat of an agent's desk, if it has one. */
  seatOf(agentId: string): Point | undefined;
  setReducedMotion(on: boolean): void;
  setBackground(color: string): void;
  stats(): OfficeStats;
  /** Plays the director's scene and its cues (P3-11, ADR 0060). */
  apply(scene: Scene, cues: readonly Cue[]): void;
  /** Marks the selected agent with a ring at its feet (`1`-`9`, a click), or none. */
  select(agentId: string | undefined): void;
  /** Day / night: how dark the office is (0 day, up to 0.4 night; changed at once, never faded). */
  setShade(level: number): void;
  /** Where an agent is drawn, in CSS pixels from the canvas's top-left (for labels over it). */
  pointOf(agentId: string): { x: number; y: number } | undefined;
  /** Zooms by a factor (clamped from the fitted view to 4×), around a point on the canvas (CSS px). */
  zoomBy(factor: number, around?: { x: number; y: number }): void;
  /** Moves the view by CSS pixels (clamped so the office stays in view). */
  panBy(dx: number, dy: number): void;
  /** Back to the whole office, fitted. */
  resetView(): void;
  /** How far the view is zoomed in from the fitted office (1 = fitted). */
  readonly zoomLevel: number;
  /** Agents waiting on the user for something the user has not seen yet: they wave (R4). */
  setWaving(agentIds: readonly string[]): void;
  /** Each agent's status, for its name tag (R3b). */
  setStatuses(statuses: Readonly<Record<string, AgentStatus>>): void;
  /** The rooms' labels in the user's language. */
  setRoomLabels(labels: Partial<Record<RoomKind, string>>): void;
  /** Room kept free at the top of the canvas (the HUD floating over it): the office fits below. */
  setInset(top: number): void;
  /** Frees everything; the handle does nothing afterwards. */
  destroy(): void;
}

/** Removes a node that may not exist (typed as always there by its library). */
const removeNode = (node: Node | null | undefined): void => {
  node?.parentNode?.removeChild(node);
};

/** Most agents the layout makes desks for (20 agents and the lead fit, ADR 0058). */
const MAX_DESKS = 24;

interface Walker {
  path: Point[];
  elapsed: number;
  done: () => void;
}

interface Body {
  agent: OfficeAgent;
  sprite: Sprite;
  tile: Point;
  frame: OfficeFrame;
  desk: number | undefined;
  /**
   * Where the agent stands in the old 16-pixel frame (the tile's left edge, 4 px above it): what bubbles
   * and the selection ring are placed from, whatever size the art is.
   */
  anchor: Point;
  /** Bumped by every walk, place or reduced-motion change: a path found for an older one is dropped. */
  seq: number;
}

/**
 * The living office (§1.15, §1.16): one atlas texture, the static room drawn once into a cached
 * texture, agents as pooled sprites sorted by depth and culled off screen, 60 fps while someone walks
 * and 30 when idle, nothing at all while the tab is hidden; paths come from the A* worker.
 */
export const createOffice = async (options: OfficeOptions): Promise<OfficeHandle> => {
  const app = new Application();
  await app.init({
    // WebGL only: without it the Office screen says so and points to Home (no untested fallback).
    preference: ["webgl"],
    background: options.background,
    antialias: false,
    autoDensity: true,
    resolution: Math.min(2, globalThis.devicePixelRatio || 1),
    roundPixels: true,
    resizeTo: options.host,
    hello: false,
    // The page owns Tab (office <-> dashboard, ADR 0050) and gives screen readers the team as a list.
    accessibilityOptions: { enabledByDefault: false, activateOnTab: false },
  });
  let paths: Pathfinder | undefined;
  let textures: OfficeTextures | undefined;
  try {
    return build(
      app,
      options,
      (p) => (paths = p),
      (t) => (textures = t),
    );
  } catch (error) {
    // Nothing keeps running after a failed start: no render loop, no GL context, no worker.
    paths?.dispose();
    app.destroy({ removeView: true }, { children: true });
    textures?.destroy();
    throw error;
  }
};

const build = (
  app: Application,
  options: OfficeOptions,
  keepPaths: (p: Pathfinder) => void,
  keepTextures: (t: OfficeTextures) => void,
): OfficeHandle => {
  const { host } = options;
  // On phones and tablets PixiJS adds a focusable "enable accessibility" button to the page; the office
  // does not use PixiJS's overlay, so it goes.
  // (Only there: elsewhere PixiJS creates none, whatever its type says.)
  removeNode(app.renderer.accessibility.hookDiv);
  app.canvas.setAttribute("aria-hidden", "true");
  host.appendChild(app.canvas);
  const textures = createTextures(buildOfficeAtlas());
  keepTextures(textures);
  const avatars = createAvatarTextures();
  const tags = createTagLayer({
    // An empty token would make the canvas reject the font (and draw at half size).
    fontFamily:
      options.fontFamily === undefined || options.fontFamily.trim() === ""
        ? "system-ui, sans-serif"
        : options.fontFamily,
    // A drag that ends on a label is a pan, not a click.
    ...(options.onRoom === undefined
      ? {}
      : { onRoom: (kind: RoomKind) => (dragged ? undefined : options.onRoom?.(kind)) }),
  });
  let statuses: Readonly<Record<string, AgentStatus>> = {};
  let waving: ReadonlySet<string> = new Set();
  let roomLabels: Partial<Record<RoomKind, string>> = options.roomLabels ?? {};
  const scratch = new PixiPoint();
  /** Labels for the rooms that have one, at their room's top-left corner. */
  const showRoomLabels = (): void => {
    tags.setRooms(
      LABELLED_ROOMS.flatMap((kind) => {
        const text = roomLabels[kind];
        return text === undefined ? [] : [{ kind, text }];
      }),
    );
    placeRoomLabels();
  };
  const placeRoomLabels = (): void => {
    for (const r of layout.rooms) {
      if (roomLabels[r.kind] === undefined) continue;
      // Centred over the room on the top edge of its wall (Office v2): above what hangs on the wall.
      scratch.set((r.rect.x + r.rect.w / 2) * TILE, (r.rect.y - 1) * TILE - 2);
      tags.placeRoom(r.kind, world.toGlobal(scratch));
    }
  };
  /** An agent's tag: its name and its status's shape. */
  const tagOf = (body: Body): void => {
    tags.setTag(body.agent.id, body.agent.name, tagStatusOf(statuses[body.agent.id] ?? "idle"));
  };
  /** A desk's frame: its kind (monitors or a laptop) and whether its screens show work. */
  const deskFrame = (i: number, on: boolean): string =>
    `desk2:${deskKindOf(options.seed, i)}:${on ? "on" : "off"}`;

  const world = new Container({ label: "office-world" });
  // The room takes no pointer events and is not walked by the culler (it is one cached texture).
  const people = new Container({ label: "office-agents", sortableChildren: true });
  // Parcels, lamps, ticks and the like sit on the room; bubbles float above everyone.
  const propsLayer = new Container({ label: "office-props", eventMode: "none" });
  const bubbleLayer = new Container({ label: "office-bubbles", eventMode: "none" });
  // Night falls over the room and the agents; bubbles stay bright above it.
  const shade = new Graphics({ label: "office-night", eventMode: "none" });
  const ring = new Sprite();
  ring.visible = false;
  let selected: string | undefined;
  let shadeLevel = 0;
  let insetTop = 0;
  /** Night over the whole room, redrawn when the room grows. */
  const drawShade = (): void => {
    shade.clear();
    if (shadeLevel > 0) {
      shade
        .rect(0, 0, layout.cols * TILE, layout.rows * TILE)
        .fill({ color: 0x1b1f3a, alpha: Math.min(0.6, shadeLevel) });
    }
  };
  app.stage.addChild(world, tags.container);

  let layout = generateLayout({ seed: options.seed, desks: options.team.length });
  const makeRoom = (): Container => {
    const r = buildStaticLayer(layout, textures, (i) => deskFrame(i, false));
    r.eventMode = "none";
    r.cullableChildren = false;
    return r;
  };
  let room = makeRoom();
  let paths = createPathfinder(layout, options.createWorker);
  keepPaths(paths);
  // Props above the people (R3): a parcel waiting at a desk sits on the desk, the ring over the feet.
  world.addChild(room, people, propsLayer, shade, bubbleLayer);
  propsLayer.addChild(ring);
  ring.texture = textures.frame("prop:ring");

  let destroyed = false;
  let reducedMotion = options.reducedMotion;
  const gone = (): boolean => destroyed;
  const motionReduced = (): boolean => reducedMotion;
  let desks = new Map<string, number>();
  const bodies = new Map<string, Body>();
  const pool: Sprite[] = [];
  const walkers = new Map<string, Walker>();
  /** Each desk's lit version (shown while it works) and its chair (R3). */
  const monitorSprites: Sprite[] = [];
  const chairSprites: Sprite[] = [];
  /** Desks whose chair is turned away (their agent is away). */
  const turnedDesks = new Set<number>();
  /** Desks whose monitor shows work; until a scene says otherwise, every occupied desk. */
  let monitorsOn: Set<number> | undefined;
  /** Agents walking out through the door before they go (§2.1 stopped). */
  const leaving = new Set<string>();
  let lifeMoving = false;

  /** The user's view (R3b): how far zoomed in from the fitted office, and how far moved (CSS px). */
  let userZoom = 1;
  let pan = { x: 0, y: 0 };
  const MAX_ZOOM = 4;
  const fit = (): void => {
    const height = Math.max(1, app.screen.height - insetTop);
    const base = fitZoom(layout, app.screen.width, height);
    const zoom = base * userZoom;
    const w = layout.cols * TILE * zoom;
    const h = layout.rows * TILE * zoom;
    // Centred when it fits; otherwise moved by the pan, never past the office's edges.
    const limitX = Math.max(0, (w - app.screen.width) / 2);
    const limitY = Math.max(0, (h - height) / 2);
    pan = {
      x: Math.min(limitX, Math.max(-limitX, pan.x)),
      y: Math.min(limitY, Math.max(-limitY, pan.y)),
    };
    world.scale.set(zoom);
    world.position.set(
      Math.round((app.screen.width - w) / 2 + pan.x),
      Math.round(insetTop + (height - h) / 2 + pan.y),
    );
    placeRoomLabels();
  };
  const zoomBy = (factor: number, around?: { x: number; y: number }): void => {
    const next = Math.min(MAX_ZOOM, Math.max(1, userZoom * factor));
    if (next === userZoom) return;
    // The point under the pointer stays under it.
    const midX = app.screen.width / 2;
    const midY = insetTop + (app.screen.height - insetTop) / 2;
    const cx = around?.x ?? midX;
    const cy = around?.y ?? midY;
    const ratio = next / userZoom;
    pan = {
      x: (pan.x - (cx - midX)) * ratio + (cx - midX),
      y: (pan.y - (cy - midY)) * ratio + (cy - midY),
    };
    userZoom = next;
    fit();
  };
  // Wheel zooms, a drag on the canvas pans; a drag never counts as a click on an agent.
  let dragFrom: { x: number; y: number; px: number; py: number } | undefined;
  let dragged = false;
  // The wheel scrolls the page; Ctrl + wheel (and a trackpad pinch, which browsers send as one) zooms,
  // in proportion to how far it turned.
  const onWheel = (e: WheelEvent): void => {
    if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
    e.preventDefault();
    const r = app.canvas.getBoundingClientRect();
    const factor = Math.exp(-Math.max(-200, Math.min(200, e.deltaY)) * 0.0025);
    zoomBy(factor, { x: e.clientX - r.left, y: e.clientY - r.top });
  };
  const onDown = (e: PointerEvent): void => {
    dragFrom = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    dragged = false;
  };
  const onMove = (e: PointerEvent): void => {
    if (dragFrom === undefined || (e.buttons & 1) === 0) return;
    const dx = e.clientX - dragFrom.x;
    const dy = e.clientY - dragFrom.y;
    if (!dragged && Math.hypot(dx, dy) < 5) return;
    dragged = true;
    app.canvas.style.cursor = "grabbing";
    pan = { x: dragFrom.px + dx, y: dragFrom.py + dy };
    fit();
  };
  const onUp = (): void => {
    dragFrom = undefined;
    app.canvas.style.cursor = "";
  };
  app.canvas.addEventListener("wheel", onWheel, { passive: false });
  app.canvas.addEventListener("pointerdown", onDown);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  app.renderer.on("resize", () => {
    fit();
  });
  // `resizeTo` follows window resizes only; the host can change size on its own (a scrollbar appears).
  const resizer = new ResizeObserver(() => {
    if (!destroyed) app.resize();
  });
  resizer.observe(host);

  const pace = (): void => {
    app.ticker.maxFPS = walkers.size > 0 || lifeMoving ? 60 : 30;
  };

  const show = (body: Body, x: number, y: number, frame: OfficeFrame, mirror = false): void => {
    body.frame = frame;
    const s = body.sprite;
    s.texture = avatars.frame(body.agent, POSE_OF[frame]);
    // Half-scale art (R3); a mirrored side frame flips around its centre.
    s.anchor.set(mirror ? 1 : 0, 0);
    s.scale.set(mirror ? -ART_SCALE : ART_SCALE, ART_SCALE);
    const at = personAt(x, y, frame);
    s.position.set(at.left, at.top);
    s.zIndex = at.z;
    // The old 16-pixel frame's origin, moved with the person (a seated one sits half a tile right).
    body.anchor = { x: at.left + 2, y: y * TILE - 4 };
  };

  /** Stops an agent's walk where it is now (its tile becomes the one it was on). */
  const interrupt = (body: Body): void => {
    const w = walkers.get(body.agent.id);
    if (w === undefined) return;
    const at = walkAt(w.path, w.elapsed);
    body.tile = { x: Math.round(at.x), y: Math.round(at.y) };
    walkers.delete(body.agent.id);
    w.done();
  };

  const take = (agent: OfficeAgent): Sprite => {
    const s = pool.pop() ?? new Sprite();
    s.visible = true;
    s.cullable = true;
    s.removeAllListeners("pointertap");
    const select = options.onSelect;
    if (select === undefined) {
      s.eventMode = "none";
      s.cursor = "default";
    } else {
      s.eventMode = "static";
      s.cursor = "pointer";
      s.on("pointertap", () => {
        if (!dragged) select(agent.id);
      });
      s.removeAllListeners("pointerover");
      s.removeAllListeners("pointerout");
      s.on("pointerover", () => options.onHover?.(agent.id));
      s.on("pointerout", () => options.onHover?.(undefined));
    }
    people.addChild(s);
    return s;
  };

  /**
   * The redesign's furniture that changes (R3): a desk at work gets its lit screens drawn over the room's
   * own (off) desk; each desk's chair back sits over its seated agent. Both are among the people, so
   * depth sorts them. Desks with dark screens and the plants are in the cached room (one quad).
   */
  const drawFurniture = (): void => {
    while (monitorSprites.length > layout.desks.length) monitorSprites.pop()?.destroy();
    while (chairSprites.length > layout.desks.length) chairSprites.pop()?.destroy();
    const used = monitorsOn ?? new Set(desks.values());
    layout.desks.forEach((d, i) => {
      let desk = monitorSprites[i];
      if (desk === undefined) {
        desk = new Sprite({ eventMode: "none" });
        desk.scale.set(ART_SCALE);
        monitorSprites[i] = desk;
        people.addChild(desk);
      }
      desk.visible = used.has(i);
      desk.texture = textures.frame(deskFrame(i, true));
      desk.position.set(d.desk.x * TILE, d.desk.y * TILE - 4);
      desk.zIndex = d.desk.y * TILE + 8;
      let chair = chairSprites[i];
      if (chair === undefined) {
        chair = new Sprite({ eventMode: "none", texture: textures.frame("chair2:back") });
        chair.scale.set(ART_SCALE);
        chairSprites[i] = chair;
        people.addChild(chair);
      }
      // An away agent's chair is pushed back and turned (§2.1 offline), the desk's own chair.
      const away = turnedDesks.has(i);
      chair.rotation = away ? 0.35 : 0;
      chair.position.set(d.seat.x * TILE + (away ? 10 : 6), d.seat.y * TILE + (away ? 9 : 7));
      chair.zIndex = d.seat.y * TILE + 3;
    });
  };

  const rebuildRoom = (): void => {
    world.removeChild(room);
    room.destroy({ children: true });
    room = makeRoom();
    world.addChildAt(room, 0);
    paths.dispose();
    paths = createPathfinder(layout, options.createWorker);
    drawShade();
    fit();
  };

  /** After the people's texture was re-packed: every agent takes its frame again (walkers next tick). */
  const reshowAll = (): void => {
    for (const body of bodies.values()) {
      if (!walkers.has(body.agent.id)) show(body, body.tile.x, body.tile.y, body.frame);
    }
  };

  const setTeam = (team: readonly OfficeAgent[]): void => {
    if (destroyed) return;
    const needed = Math.min(MAX_DESKS, team.length);
    if (needed > layout.desks.length) {
      layout = generateLayout({ seed: options.seed, desks: needed });
      rebuildRoom();
    }
    desks = assignDesks(team, layout.desks.length, desks);
    const ids = new Set(team.map((a) => a.id));
    const remove = (id: string, body: Body, walkedOut = false): void => {
      // A walk out ends here only if it is still leaving (it may have been re-added on the way).
      if (bodies.get(id) !== body || (walkedOut && !leaving.has(id))) return;
      body.sprite.visible = false;
      people.removeChild(body.sprite);
      pool.push(body.sprite);
      bodies.delete(id);
      leaving.delete(id);
      tags.removeTag(id);
      // Its frames go with it (a walk out ends after setTeam, so they go here).
      if (avatars.ensure([...bodies.values()].map((b) => b.agent))) reshowAll();
    };
    for (const [id, body] of bodies) {
      if (ids.has(id) || leaving.has(id)) continue;
      interrupt(body);
      if (reducedMotion || !body.sprite.visible) {
        remove(id, body);
        continue;
      }
      // It leaves through the front door, then goes (§2.1 stopped).
      leaving.add(id);
      void walkTo(id, layout.spots.frontDoor).then(() => {
        remove(id, body, true);
      });
    }
    // Every agent still drawn (newcomers, and leavers walking out) has its frames in the one texture.
    const repacked = avatars.ensure([...team, ...[...bodies.values()].map((b) => b.agent)]);
    if (repacked) reshowAll();
    for (const agent of team) {
      const desk = desks.get(agent.id);
      const seat = desk === undefined ? undefined : layout.desks[desk]?.seat;
      const existing = bodies.get(agent.id);
      if (existing !== undefined && leaving.has(agent.id)) {
        // Back before it reached the door.
        leaving.delete(agent.id);
      }
      if (existing !== undefined) {
        const roleChanged = existing.agent.role !== agent.role;
        existing.agent = agent;
        if (existing.desk === undefined && seat !== undefined) {
          // A desk freed up for an agent who had none: it sits down.
          interrupt(existing);
          existing.seq += 1;
          existing.desk = desk;
          existing.tile = seat;
          show(existing, seat.x, seat.y, "type-0");
        } else if (roleChanged && !walkers.has(agent.id)) {
          show(existing, existing.tile.x, existing.tile.y, existing.frame);
        }
        continue;
      }
      const tile = seat ?? layout.spots.door;
      const body: Body = {
        agent,
        sprite: take(agent),
        tile,
        frame: "type-0",
        desk,
        anchor: { x: tile.x * TILE, y: tile.y * TILE - 4 },
        seq: 0,
      };
      bodies.set(agent.id, body);
      show(body, tile.x, tile.y, seat === undefined ? "down-stand" : "type-0");
    }
    for (const body of bodies.values()) tagOf(body);
    drawFurniture();
    pace();
  };

  /** The device's resolution (the most this office ever draws with), and the climb back to it. */
  const baseResolution = app.renderer.resolution;
  let highStreak = 0;
  // Frames actually drawn in the last second (the ticker's own FPS reports the display rate).
  let frames = 0;
  let windowMs = 0;
  let measuredFps = 0;
  const tick = (ticker: { elapsedMS: number; deltaMS: number }): void => {
    frames += 1;
    windowMs += ticker.elapsedMS;
    if (windowMs >= 1000) {
      measuredFps = (frames * 1000) / windowMs;
      frames = 0;
      windowMs = 0;
      // Fewer pixels when this machine cannot keep up while things move (adaptive resolution).
      const step = adaptResolution({
        current: app.renderer.resolution,
        base: baseResolution,
        fps: measuredFps,
        active: app.ticker.maxFPS === 60,
        low: 0,
        high: highStreak,
      });
      highStreak = step.high;
      if (step.next !== app.renderer.resolution) {
        app.renderer.resize(app.screen.width, app.screen.height, step.next);
      }
    }
    lifeMoving = life.tick(ticker.deltaMS);
    for (const [id, w] of walkers) {
      const body = bodies.get(id);
      if (body === undefined) {
        walkers.delete(id);
        w.done();
        continue;
      }
      w.elapsed += ticker.deltaMS;
      const at = walkAt(w.path, w.elapsed);
      show(body, at.x, at.y, at.frame, at.mirror);
      if (at.done) {
        body.tile = w.path.at(-1) ?? body.tile;
        walkers.delete(id);
        w.done();
      }
    }
    // Name tags follow the heads (screen space, so the text stays crisp).
    for (const [id, body] of bodies) {
      if (!body.sprite.visible) {
        tags.placeTag(id, undefined);
        continue;
      }
      scratch.set(body.anchor.x + 8, body.sprite.y + 1);
      tags.placeTag(id, world.toGlobal(scratch));
    }
    // The ring (after the walkers moved) follows the selected agent.
    const chosen = selected === undefined ? undefined : bodies.get(selected);
    ring.visible = chosen?.sprite.visible === true;
    if (chosen !== undefined) ring.position.set(chosen.anchor.x, chosen.anchor.y + 4);
    pace();
  };

  // Nothing at all while the tab is hidden (§1.16), including a tab that opened hidden.
  const onVisibility = (): void => {
    if (destroyed) return;
    if (document.hidden) app.ticker.stop();
    else app.ticker.start();
  };
  document.addEventListener("visibilitychange", onVisibility);
  onVisibility();

  const life: Life = createLife({
    layout: () => layout,
    textures,
    props: propsLayer,
    bubbles: bubbleLayer,
    reduced: () => reducedMotion,
    has: (id) => bodies.has(id) && !leaving.has(id),
    tileOf: (id) => bodies.get(id)?.tile,
    drawnAt: (id) => {
      const b = bodies.get(id);
      // The old 16-pixel frame's origin, raised for the taller people (R3): bubbles clear the head.
      return b === undefined ? undefined : { x: b.anchor.x, y: b.anchor.y - 10 };
    },
    walk: walkTo,
    place: (id, to, frame) => {
      place(id, to, frame);
    },
    frame: (id, frame) => {
      const body = bodies.get(id);
      if (body !== undefined && !walkers.has(id)) show(body, body.tile.x, body.tile.y, frame);
    },
    visible: (id, on) => {
      const body = bodies.get(id);
      if (body !== undefined) body.sprite.visible = on;
    },
    walking: (id) => walkers.has(id),
    waving: (id) => waving.has(id),
    seatOf: (id) => {
      const desk = desks.get(id);
      return desk === undefined ? undefined : layout.desks[desk]?.seat;
    },
    deskOf: (id) => desks.get(id),
    turnChair: (id, away) => {
      const desk = desks.get(id);
      if (desk === undefined) return;
      if (away) turnedDesks.add(desk);
      else turnedDesks.delete(desk);
      drawFurniture();
    },
    setMonitor: (desk, on) => {
      monitorsOn ??= new Set();
      if (on) monitorsOn.add(desk);
      else monitorsOn.delete(desk);
      const s = monitorSprites[desk];
      if (s !== undefined) s.visible = on;
    },
  });

  // Frames run only once life exists.
  app.ticker.add(tick);
  setTeam(options.team);
  fit();
  showRoomLabels();
  pace();

  async function walkTo(agentId: string, to: Point): Promise<void> {
    const body = bodies.get(agentId);
    if (destroyed || body === undefined) return;
    interrupt(body);
    body.seq += 1;
    const mine = body.seq;
    if (reducedMotion) {
      place(agentId, to);
      return;
    }
    const path = await paths.find(body.tile, to);
    // Something else moved this agent meanwhile (or the office went away): that wins.
    // (Read through functions: the awaited path may have taken a while, and these can change.)
    if (gone() || bodies.get(agentId) !== body || body.seq !== mine) return;
    if (motionReduced()) {
      place(agentId, to);
      return;
    }
    if (path === null) return;
    await new Promise<void>((resolve) => {
      walkers.set(agentId, { path, elapsed: 0, done: resolve });
      pace();
    });
  }

  const place = (agentId: string, to: Point, frame: OfficeFrame = "down-stand"): void => {
    const body = bodies.get(agentId);
    if (destroyed || body === undefined) return;
    interrupt(body);
    body.seq += 1;
    body.tile = to;
    show(body, to.x, to.y, frame);
    pace();
  };

  return {
    get layout() {
      return layout;
    },
    setTeam,
    walk: walkTo,
    place,
    seatOf(agentId) {
      const desk = desks.get(agentId);
      return desk === undefined ? undefined : layout.desks[desk]?.seat;
    },
    setReducedMotion(on) {
      if (destroyed) return;
      reducedMotion = on;
      if (!on) return;
      life.settle();
      // Anyone walking arrives at once.
      for (const [id, w] of [...walkers]) {
        const body = bodies.get(id);
        const end = w.path.at(-1);
        walkers.delete(id);
        if (body !== undefined && end !== undefined) {
          body.seq += 1;
          body.tile = end;
          show(body, end.x, end.y, "down-stand");
        }
        w.done();
      }
      pace();
    },
    zoomBy(factor, around) {
      if (!destroyed) zoomBy(factor, around);
    },
    panBy(dx, dy) {
      if (destroyed) return;
      pan = { x: pan.x + dx, y: pan.y + dy };
      fit();
    },
    resetView() {
      if (destroyed) return;
      userZoom = 1;
      pan = { x: 0, y: 0 };
      fit();
    },
    get zoomLevel() {
      return userZoom;
    },
    setWaving(ids) {
      if (destroyed) return;
      const next = new Set(ids);
      if (next.size === waving.size && [...next].every((id) => waving.has(id))) return;
      waving = next;
      life.refresh();
    },
    setStatuses(next) {
      if (destroyed) return;
      statuses = next;
      for (const body of bodies.values()) tagOf(body);
    },
    setRoomLabels(labels) {
      if (destroyed) return;
      roomLabels = labels;
      showRoomLabels();
    },
    select(agentId) {
      selected = agentId;
    },
    setShade(level) {
      if (destroyed || level === shadeLevel) return;
      shadeLevel = level;
      drawShade();
    },
    setInset(top) {
      if (destroyed || top === insetTop) return;
      insetTop = Math.max(0, Math.round(top));
      fit();
    },
    pointOf(agentId) {
      const s = bodies.get(agentId)?.sprite;
      if (s === undefined || destroyed) return undefined;
      const r = s.getBounds();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y) };
    },
    apply(scene, cues) {
      if (destroyed) return;
      life.apply(scene, cues);
      pace();
    },
    setBackground(color) {
      if (!destroyed) app.renderer.background.color = color;
    },
    stats() {
      return {
        fps: destroyed ? 0 : measuredFps,
        maxFps: destroyed ? 0 : app.ticker.maxFPS,
        running: !destroyed && app.ticker.started,
        agents: bodies.size,
        walking: walkers.size,
        scene: life.summary(),
        shade: shadeLevel,
        selected,
        rooms: tags.roomCentres(),
        zoom: userZoom,
        resolution: destroyed ? 0 : app.renderer.resolution,
        frames: Object.fromEntries([...bodies].map(([id, b]) => [id, b.frame])),
        points: Object.fromEntries(
          [...bodies]
            .filter(([, b]) => b.sprite.visible && !destroyed)
            .map(([id, b]) => {
              const r = b.sprite.getBounds();
              return [id, { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }];
            }),
        ),
      };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      app.canvas.removeEventListener("wheel", onWheel);
      app.canvas.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      resizer.disconnect();
      for (const w of walkers.values()) w.done();
      walkers.clear();
      bodies.clear();
      paths.dispose();
      app.ticker.remove(tick);
      life.destroy();
      tags.destroy();
      app.destroy({ removeView: true }, { children: true });
      textures.destroy();
      avatars.destroy();
      for (const s of pool) s.destroy();
      pool.length = 0;
    },
  };
};
