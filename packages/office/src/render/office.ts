// PixiJS compiles shaders with `new Function` unless this polyfill is loaded first; the UI's CSP allows no
// eval (ADR 0046), so it comes before anything else from pixi.js.
import "pixi.js/unsafe-eval";
import { Application, Container, CullerPlugin, extensions, Sprite } from "pixi.js";
import { generateLayout } from "../layout/generate.js";
import { TILE, type Layout, type Point } from "../layout/types.js";
import { createPathfinder, type Pathfinder } from "../path/pathfinder.js";
import type { PathWorker } from "../path/protocol.js";
import { agentFrameName } from "../sprites/agents.js";
import type { AgentFrame } from "../sprites/art.js";
import { buildOfficeAtlas } from "../sprites/atlas.js";
import { assignDesks, fitZoom, variantOf, walkAt, type OfficeAgent } from "./plan.js";
import { buildStaticLayer } from "./static-layer.js";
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
}

export interface OfficeStats {
  fps: number;
  /** The frame rate cap now: 60 while something moves, 30 when idle (§1.16). */
  maxFps: number;
  running: boolean;
  agents: number;
  walking: number;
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
  place(agentId: string, to: Point, frame?: AgentFrame): void;
  /** The seat of an agent's desk, if it has one. */
  seatOf(agentId: string): Point | undefined;
  setReducedMotion(on: boolean): void;
  setBackground(color: string): void;
  stats(): OfficeStats;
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
  frame: AgentFrame;
  desk: number | undefined;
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
  const world = new Container({ label: "office-world" });
  // Monitors and the room take no pointer events and are not walked by the culler (they are always in
  // view, and the room is one cached texture).
  const monitors = new Container({ label: "office-monitors", eventMode: "none" });
  const people = new Container({ label: "office-agents", sortableChildren: true });
  app.stage.addChild(world);

  let layout = generateLayout({ seed: options.seed, desks: options.team.length });
  const makeRoom = (): Container => {
    const r = buildStaticLayer(layout, textures);
    r.eventMode = "none";
    r.cullableChildren = false;
    return r;
  };
  let room = makeRoom();
  let paths = createPathfinder(layout, options.createWorker);
  keepPaths(paths);
  world.addChild(room, monitors, people);

  let destroyed = false;
  let reducedMotion = options.reducedMotion;
  const gone = (): boolean => destroyed;
  const motionReduced = (): boolean => reducedMotion;
  let desks = new Map<string, number>();
  const bodies = new Map<string, Body>();
  const pool: Sprite[] = [];
  const walkers = new Map<string, Walker>();
  const monitorSprites: Sprite[] = [];

  const fit = (): void => {
    const zoom = fitZoom(layout, app.screen.width, app.screen.height);
    world.scale.set(zoom);
    world.position.set(
      Math.round((app.screen.width - layout.cols * TILE * zoom) / 2),
      Math.round((app.screen.height - layout.rows * TILE * zoom) / 2),
    );
  };
  app.renderer.on("resize", fit);
  // `resizeTo` follows window resizes only; the host can change size on its own (a scrollbar appears).
  const resizer = new ResizeObserver(() => {
    if (!destroyed) app.resize();
  });
  resizer.observe(host);

  const pace = (): void => {
    app.ticker.maxFPS = walkers.size > 0 ? 60 : 30;
  };

  const show = (body: Body, x: number, y: number, frame: AgentFrame, mirror = false): void => {
    body.frame = frame;
    const s = body.sprite;
    s.texture = textures.frame(agentFrameName(body.agent.role, variantOf(body.agent.id), frame));
    // Feet on the tile; a mirrored side frame flips around its centre.
    s.anchor.set(mirror ? 1 : 0, 0);
    s.scale.x = mirror ? -1 : 1;
    s.position.set(x * TILE, y * TILE - 4);
    s.zIndex = y * TILE;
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
        select(agent.id);
      });
    }
    people.addChild(s);
    return s;
  };

  /** One monitor per desk; only the textures change when desks are taken or freed. */
  const drawMonitors = (): void => {
    while (monitorSprites.length > layout.desks.length) monitorSprites.pop()?.destroy();
    const used = new Set(desks.values());
    layout.desks.forEach((d, i) => {
      let s = monitorSprites[i];
      if (s === undefined) {
        s = new Sprite();
        monitorSprites[i] = s;
        monitors.addChild(s);
      }
      s.texture = textures.frame(used.has(i) ? "prop:monitorOn" : "prop:monitorOff");
      s.position.set(d.desk.x * TILE, d.desk.y * TILE - 6);
    });
  };

  const rebuildRoom = (): void => {
    world.removeChild(room);
    room.destroy({ children: true });
    room = makeRoom();
    world.addChildAt(room, 0);
    paths.dispose();
    paths = createPathfinder(layout, options.createWorker);
    fit();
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
    for (const [id, body] of bodies) {
      if (ids.has(id)) continue;
      interrupt(body);
      body.sprite.visible = false;
      people.removeChild(body.sprite);
      pool.push(body.sprite);
      bodies.delete(id);
    }
    for (const agent of team) {
      const desk = desks.get(agent.id);
      const seat = desk === undefined ? undefined : layout.desks[desk]?.seat;
      const existing = bodies.get(agent.id);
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
      const body: Body = { agent, sprite: take(agent), tile, frame: "type-0", desk, seq: 0 };
      bodies.set(agent.id, body);
      show(body, tile.x, tile.y, seat === undefined ? "down-stand" : "type-0");
    }
    drawMonitors();
    pace();
  };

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
    }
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
    pace();
  };
  app.ticker.add(tick);

  // Nothing at all while the tab is hidden (§1.16), including a tab that opened hidden.
  const onVisibility = (): void => {
    if (destroyed) return;
    if (document.hidden) app.ticker.stop();
    else app.ticker.start();
  };
  document.addEventListener("visibilitychange", onVisibility);
  onVisibility();

  setTeam(options.team);
  fit();
  pace();

  const place = (agentId: string, to: Point, frame: AgentFrame = "down-stand"): void => {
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
    async walk(agentId, to) {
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
    },
    place,
    seatOf(agentId) {
      const desk = desks.get(agentId);
      return desk === undefined ? undefined : layout.desks[desk]?.seat;
    },
    setReducedMotion(on) {
      if (destroyed) return;
      reducedMotion = on;
      if (!on) return;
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
      };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      resizer.disconnect();
      for (const w of walkers.values()) w.done();
      walkers.clear();
      bodies.clear();
      paths.dispose();
      app.ticker.remove(tick);
      app.destroy({ removeView: true }, { children: true });
      textures.destroy();
      for (const s of pool) s.destroy();
      pool.length = 0;
    },
  };
};
