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
  /** An agent was clicked. */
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
  /** Walks an agent to a tile (instantly with reduced motion); resolves when it arrives. */
  walk(agentId: string, to: Point): Promise<void>;
  /** Puts an agent on a tile with a frame, at once. */
  place(agentId: string, to: Point, frame?: AgentFrame): void;
  /** The seat of an agent's desk, if it has one. */
  seatOf(agentId: string): Point | undefined;
  setReducedMotion(on: boolean): void;
  setBackground(color: string): void;
  stats(): OfficeStats;
  destroy(): void;
}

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
}

/**
 * The living office (§1.15, §1.16): one atlas texture, the static room drawn once into a cached
 * texture, agents as pooled sprites sorted by depth and culled off screen, 60 fps while someone walks
 * and 30 when idle, nothing at all while the tab is hidden; paths come from the A* worker.
 */
export const createOffice = async (options: OfficeOptions): Promise<OfficeHandle> => {
  const { host } = options;
  const app = new Application();
  await app.init({
    preference: "webgl",
    background: options.background,
    antialias: false,
    autoDensity: true,
    resolution: Math.min(2, globalThis.devicePixelRatio || 1),
    roundPixels: true,
    resizeTo: host,
    hello: false,
    // The page owns Tab (office <-> dashboard, ADR 0050) and gives screen readers the team as a list.
    accessibilityOptions: { enabledByDefault: false, activateOnTab: false },
  });
  app.canvas.setAttribute("aria-hidden", "true");
  host.appendChild(app.canvas);
  const textures: OfficeTextures = createTextures(buildOfficeAtlas());
  const world = new Container({ label: "office-world" });
  const monitors = new Container({ label: "office-monitors" });
  const people = new Container({ label: "office-agents", sortableChildren: true });
  app.stage.addChild(world);

  let layout = generateLayout({ seed: options.seed, desks: options.team.length });
  let room: Container = buildStaticLayer(layout, textures);
  let paths: Pathfinder = createPathfinder(layout, options.createWorker);
  world.addChild(room, monitors, people);

  let reducedMotion = options.reducedMotion;
  let desks = new Map<string, number>();
  const bodies = new Map<string, Body>();
  const pool: Sprite[] = [];
  const walkers = new Map<string, Walker>();

  const fit = (): void => {
    const zoom = fitZoom(layout, app.screen.width, app.screen.height);
    world.scale.set(zoom);
    world.position.set(
      Math.round((app.screen.width - layout.cols * TILE * zoom) / 2),
      Math.round((app.screen.height - layout.rows * TILE * zoom) / 2),
    );
  };
  app.renderer.on("resize", fit);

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

  const take = (agent: OfficeAgent): Sprite => {
    const s = pool.pop() ?? new Sprite();
    s.visible = true;
    s.cullable = true;
    s.eventMode = "static";
    s.cursor = "pointer";
    s.removeAllListeners("pointertap");
    s.on("pointertap", () => options.onSelect?.(agent.id));
    people.addChild(s);
    return s;
  };

  const drawMonitors = (): void => {
    for (const child of monitors.removeChildren()) child.destroy();
    const used = new Set(desks.values());
    layout.desks.forEach((d, i) => {
      const s = new Sprite(textures.frame(used.has(i) ? "prop:monitorOn" : "prop:monitorOff"));
      s.position.set(d.desk.x * TILE, d.desk.y * TILE - 6);
      monitors.addChild(s);
    });
  };

  const rebuildRoom = (): void => {
    world.removeChild(room);
    room.destroy({ children: true });
    room = buildStaticLayer(layout, textures);
    world.addChildAt(room, 0);
    paths.dispose();
    paths = createPathfinder(layout, options.createWorker);
    fit();
  };

  const setTeam = (team: readonly OfficeAgent[]): void => {
    const needed = Math.min(MAX_DESKS, team.length);
    if (needed > layout.desks.length) {
      layout = generateLayout({ seed: options.seed, desks: needed });
      rebuildRoom();
    }
    desks = assignDesks(team, layout.desks.length, desks);
    const ids = new Set(team.map((a) => a.id));
    for (const [id, body] of bodies) {
      if (ids.has(id)) continue;
      walkers.get(id)?.done();
      walkers.delete(id);
      body.sprite.visible = false;
      people.removeChild(body.sprite);
      pool.push(body.sprite);
      bodies.delete(id);
    }
    for (const agent of team) {
      const existing = bodies.get(agent.id);
      if (existing !== undefined) {
        existing.agent = agent;
        continue;
      }
      const desk = desks.get(agent.id);
      const seat = desk === undefined ? layout.spots.door : layout.desks[desk]?.seat;
      const tile = seat ?? layout.spots.door;
      const body: Body = { agent, sprite: take(agent), tile, frame: "type-0" };
      bodies.set(agent.id, body);
      show(body, tile.x, tile.y, desk === undefined ? "down-stand" : "type-0");
    }
    drawMonitors();
    pace();
  };

  // Frames actually drawn in the last second (the ticker's own FPS reports the display rate).
  let frames = 0;
  let windowMs = 0;
  let measuredFps = 0;
  app.ticker.add((ticker) => {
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
  });

  // Nothing at all while the tab is hidden (§1.16).
  const onVisibility = (): void => {
    if (document.hidden) app.ticker.stop();
    else app.ticker.start();
  };
  document.addEventListener("visibilitychange", onVisibility);

  setTeam(options.team);
  fit();
  pace();

  return {
    get layout() {
      return layout;
    },
    setTeam,
    async walk(agentId, to) {
      const body = bodies.get(agentId);
      if (body === undefined) return;
      walkers.get(agentId)?.done();
      walkers.delete(agentId);
      if (reducedMotion) {
        body.tile = to;
        show(body, to.x, to.y, "down-stand");
        return;
      }
      const path = await paths.find(body.tile, to);
      if (path === null || !bodies.has(agentId)) return;
      await new Promise<void>((resolve) => {
        walkers.set(agentId, { path, elapsed: 0, done: resolve });
        pace();
      });
    },
    place(agentId, to, frame = "down-stand") {
      const body = bodies.get(agentId);
      if (body === undefined) return;
      walkers.get(agentId)?.done();
      walkers.delete(agentId);
      body.tile = to;
      show(body, to.x, to.y, frame);
      pace();
    },
    seatOf(agentId) {
      const desk = desks.get(agentId);
      return desk === undefined ? undefined : layout.desks[desk]?.seat;
    },
    setReducedMotion(on) {
      reducedMotion = on;
      if (!on) return;
      // Anyone walking arrives at once.
      for (const [id, w] of walkers) {
        const body = bodies.get(id);
        const end = w.path.at(-1);
        if (body !== undefined && end !== undefined) {
          body.tile = end;
          show(body, end.x, end.y, "down-stand");
        }
        w.done();
      }
      walkers.clear();
      pace();
    },
    setBackground(color) {
      app.renderer.background.color = color;
    },
    stats() {
      return {
        fps: measuredFps,
        maxFps: app.ticker.maxFPS,
        running: app.ticker.started,
        agents: bodies.size,
        walking: walkers.size,
      };
    },
    destroy() {
      document.removeEventListener("visibilitychange", onVisibility);
      for (const w of walkers.values()) w.done();
      walkers.clear();
      paths.dispose();
      app.destroy({ removeView: true }, { children: true });
      textures.destroy();
      for (const s of pool) s.destroy();
    },
  };
};
