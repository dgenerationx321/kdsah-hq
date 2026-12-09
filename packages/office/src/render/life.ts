import { Container, Sprite, Texture } from "pixi.js";
import type { Cue, GateName, ParcelStage, Scene, AgentScene } from "../life/director.js";
import { GATES } from "../life/director.js";
import { TILE, type Layout, type Point } from "../layout/types.js";
import type { OfficeFrame } from "./plan.js";
import type { OfficeTextures } from "./textures.js";

/** What the office's life needs from the office (office.ts implements it). */
export interface Stage {
  layout(): Layout;
  textures: OfficeTextures;
  /** Above the room and the people (R3: desks are among the people): parcels, lamps, ticks, the dot. */
  props: Container;
  /** Above the agents: bubbles. */
  bubbles: Container;
  reduced(): boolean;
  has(agentId: string): boolean;
  tileOf(agentId: string): Point | undefined;
  /** Where its sprite's top-left is drawn now (pixels in the world). */
  drawnAt(agentId: string): Point | undefined;
  walk(agentId: string, to: Point): Promise<void>;
  place(agentId: string, to: Point, frame: OfficeFrame): void;
  frame(agentId: string, frame: OfficeFrame): void;
  /** Whether an agent waits for the user on something the user has not seen yet: it waves (R4). */
  waving(agentId: string): boolean;
  visible(agentId: string, on: boolean): void;
  walking(agentId: string): boolean;
  seatOf(agentId: string): Point | undefined;
  deskOf(agentId: string): number | undefined;
  setMonitor(desk: number, on: boolean): void;
  /** Turns an agent's chair away from its desk (it is away), or back (R3: the chair is the desk's own). */
  turnChair(agentId: string, away: boolean): void;
}

export interface LifeSummary {
  bubbles: number;
  parcels: number;
  inboxDot: boolean;
  ticks: number;
  costHot: boolean;
  lamps: string;
}

export interface Life {
  apply(scene: Scene, cues: readonly Cue[]): void;
  /** Reduced motion turned on: anything still moving stops where it ends. */
  settle(): void;
  /** What is shown now (for the screen's checks). */
  summary(): LifeSummary;
  /** Called every frame; true while something it animates moves (the office then runs at 60 fps). */
  tick(deltaMs: number): boolean;
  destroy(): void;
  /** Places everyone again for the current scene (who waves changed, R4). */
  refresh(): void;
}

/** How long a cue keeps an agent somewhere else before it goes back (ms). */
const MEET_MS = 4000;
const HANDOVER_MS = 2500;
const TYPE_MS = 400;
const PACE_MS = 1400;
const PARCEL_TILES_PER_SECOND = 3;
/** How often waving hands switch (R4), and how long a reaction to a merge or a bounce lasts. */
const WAVE_MS = 350;
const REACT_MS = 2_400;
const FLY_MS = 700;
/** The milestone celebration: a short burst, or a still star with reduced motion (§1.15 juice). */
const CELEBRATE_MS = 1600;
const STAR_MS = 4000;
const CONFETTI = [0xf2a53a, 0x3fae7d, 0xe0604f, 0x5b8def, 0xf6f0e4];

interface Bit {
  sprite: Sprite;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface Override {
  tile: Point;
  frame: OfficeFrame;
  bubble?: "talk";
  /** How long it lasts once it starts (ms); `until` is set when it becomes the agent's current one. */
  ms: number;
  until?: number;
}

interface Parcel {
  sprite: Sprite;
  x: number;
  y: number;
  /** Where it is heading (pixels). */
  tx: number;
  ty: number;
  /** A flight back to a desk: from, and how far along (0..1). */
  fly?: { fx: number; fy: number; t: number };
  /** Leaving for main: removed on arrival. */
  leaving: boolean;
}

const same = (a: Point | undefined, b: Point | undefined): boolean =>
  a?.x === b?.x && a?.y === b?.y && a !== undefined;

/**
 * Plays the director's scene (§1.15, §2.1): agents go to their desks, the lounge or pace; typing,
 * bubbles, parcels along the belt and back, gate lamps, the inbox dot, the hot cost meter and the
 * whiteboard ticks; and the cues' one-off moments. With reduced motion everything is placed at once:
 * no walking, no typing or pacing loops, parcels jump (phase-3.md §3 "Reduced motion").
 */
export const createLife = (stage: Stage): Life => {
  const { textures } = stage;
  let now = 0;
  let scene: Scene | undefined;
  const goals = new Map<string, Point>();
  /** The frame each agent should show when it reaches its goal. */
  const goalFrames = new Map<string, OfficeFrame>();
  const overrides = new Map<string, Override[]>();
  /** The first apply shows the office as it is: nothing walks or rolls in (ADR 0060 §1). */
  let first = true;
  const bubbleSprites = new Map<string, Sprite>();
  const parcels = new Map<number, Parcel>();
  /** Agents whose chair is turned away (away from their desk). */
  const chairs = new Set<string>();
  const lamps = new Map<GateName, Sprite>();
  const ticks: Sprite[] = [];
  const dot = new Sprite(textures.frame("prop:dot"));
  const hotMeter = new Sprite(textures.frame("prop:costMeter:hot"));
  dot.visible = false;
  hotMeter.visible = false;
  stage.props.addChild(dot, hotMeter);
  let typeClock = 0;
  let typeFrame: OfficeFrame = "type-0";
  let waveFrame: OfficeFrame = "wave-0";
  let waveClock = 0;
  let paceClock = 0;
  let paceSide = false;
  const bits: Bit[] = [];
  let celebrateLeft = 0;
  const star = new Sprite(textures.frame("prop:star"));
  star.visible = false;
  let starLeft = 0;
  stage.bubbles.addChild(star);

  /** Confetti over the whiteboard; with reduced motion, a still star for a few seconds instead. */
  const celebrate = (): void => {
    const board = stage.layout().furniture.find((f) => f.kind === "whiteboard");
    if (board === undefined) return;
    const cx = (board.x + board.w / 2) * TILE;
    const cy = board.y * TILE + 4;
    if (stage.reduced()) {
      star.position.set(cx - 8, cy);
      star.visible = true;
      starLeft = STAR_MS;
      return;
    }
    for (let i = 0; i < 28; i += 1) {
      const s = new Sprite(Texture.WHITE);
      s.width = 2;
      s.height = 2;
      s.tint = CONFETTI[i % CONFETTI.length] ?? 0xf2a53a;
      stage.bubbles.addChild(s);
      // Spread by index, not by chance: the same burst every time.
      const angle = (Math.PI * 2 * i) / 28;
      const speed = 40 + (i % 5) * 12;
      bits.push({
        sprite: s,
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 50,
      });
    }
    celebrateLeft = CELEBRATE_MS;
  };

  /** A walkable tile beside a seat, for pacing and for the lead standing by a desk. */
  const besideSeat = (seat: Point): Point | undefined => {
    const l = stage.layout();
    return [
      { x: seat.x + 1, y: seat.y },
      { x: seat.x - 1, y: seat.y },
      { x: seat.x, y: seat.y + 1 },
    ].find((p) => l.walkable[p.y * l.cols + p.x] === 1);
  };

  /**
   * Typing at the monitor (seen from behind), relaxed (turned to the room), or standing at its desk; the
   * redesign's reactions (R4): waiting on the user, it stands and waves until the user has seen the item
   * (a still raised hand with reduced motion, then the "!" alone); in the lounge it has chai; stuck, it
   * scratches its head between paces.
   */
  const frameFor = (a: AgentScene): OfficeFrame => {
    if (a.place === "lounge") return "chai";
    if (a.place === "desk" && a.bubble === "alert") {
      if (!stage.waving(a.id)) return "down-stand";
      return stage.reduced() ? "hand-up" : waveFrame;
    }
    if (a.place === "pace") return "scratch";
    return a.pose === "typing"
      ? stage.reduced()
        ? "type-0"
        : typeFrame
      : a.pose === "idle"
        ? "down-stand"
        : "up-stand";
  };

  const current = (id: string): Override | undefined => overrides.get(id)?.[0];

  /** Whether a tile is a sofa seat (the lounge's first spots; the rest are floor). */
  const onSofa = (p: Point): boolean =>
    stage.layout().furniture.some((f) => f.kind === "sofa" && f.x === p.x && f.y === p.y);

  /** Where an agent belongs in the scene. */
  const targetOf = (a: AgentScene, loungeIndex: number): Point | undefined => {
    const l = stage.layout();
    if (a.place === "lounge") return l.spots.lounge[loungeIndex % l.spots.lounge.length];
    const seat = stage.seatOf(a.id);
    // Stuck, with reduced motion (no pacing): it stands beside its desk, so it still reads as stuck.
    if (a.place === "pace" && stage.reduced() && seat !== undefined)
      return besideSeat(seat) ?? seat;
    return seat ?? l.spots.door;
  };

  /** Sends an agent to a tile (walking, or at once with reduced motion), then shows `frame` there. */
  const go = (id: string, to: Point, frame: OfficeFrame): void => {
    // The frame wanted on arrival can change while it walks (it was seen, it stopped waving).
    goalFrames.set(id, frame);
    if (same(goals.get(id), to) && (stage.walking(id) || same(stage.tileOf(id), to))) {
      if (!stage.walking(id)) stage.frame(id, frame);
      return;
    }
    goals.set(id, to);
    if (first || stage.reduced() || same(stage.tileOf(id), to)) {
      stage.place(id, to, frame);
      return;
    }
    void stage.walk(id, to).then(() => {
      if (!same(goals.get(id), to) || stage.walking(id)) return;
      // Arrived, or no path there (then it is put there, rather than asking again on every change).
      const wanted = goalFrames.get(id) ?? frame;
      if (same(stage.tileOf(id), to)) stage.frame(id, wanted);
      else stage.place(id, to, wanted);
    });
  };

  const bubble = (
    id: string,
    kind: "alert" | "key" | "clock" | "stuck" | "talk" | undefined,
  ): void => {
    const s = bubbleSprites.get(id);
    if (kind === undefined) {
      if (s !== undefined) s.visible = false;
      return;
    }
    const frame =
      kind === "alert"
        ? "prop:bubble"
        : kind === "key"
          ? "prop:bubbleKey"
          : kind === "clock"
            ? "prop:bubbleClock"
            : kind === "stuck"
              ? "prop:bubbleStuck"
              : "prop:bubbleTalk";
    const sprite = s ?? new Sprite();
    if (s === undefined) {
      bubbleSprites.set(id, sprite);
      stage.bubbles.addChild(sprite);
    }
    sprite.texture = textures.frame(frame);
    sprite.visible = true;
  };

  const chair = (id: string, seat: Point | undefined): void => {
    const away = seat !== undefined;
    if (away === chairs.has(id)) return;
    if (away) chairs.add(id);
    else chairs.delete(id);
    stage.turnChair(id, away);
  };

  /** Where a parcel at a stage sits on the belt (pixels), or its author's desk. */
  const parcelAt = (stageName: ParcelStage, author: string | undefined): Point | undefined => {
    const l = stage.layout();
    const beltY = l.belt[0]?.y ?? 0;
    const on = (x: number): Point => ({ x: x * TILE, y: beltY * TILE - 3 });
    switch (stageName) {
      case "start":
        return on((l.belt[0]?.x ?? 2) + 1);
      case "qa":
        return on(l.spots.qaGate.x - 1);
      case "security":
        return on(l.spots.securityGate.x - 1);
      case "review":
        return on(l.spots.reviewGate.x - 1);
      case "ready":
        return on(l.spots.reviewGate.x + 2);
      case "desk": {
        const desk = author === undefined ? undefined : stage.deskOf(author);
        const d = desk === undefined ? undefined : l.desks[desk];
        return d === undefined ? undefined : { x: d.desk.x * TILE, y: d.desk.y * TILE - 8 };
      }
    }
  };

  const placeAgents = (s: Scene): void => {
    let lounge = 0;
    const deskAgents = new Set<number>();
    for (const a of s.agents) {
      if (!stage.has(a.id)) continue;
      const desk = stage.deskOf(a.id);
      const index = a.place === "lounge" ? lounge++ : 0;
      const override = current(a.id);
      if (a.place === "away") {
        // Offline: the desk is empty and its chair turned (§2.1).
        stage.visible(a.id, false);
        chair(a.id, stage.seatOf(a.id));
        bubble(a.id, undefined);
        continue;
      }
      stage.visible(a.id, true);
      chair(a.id, undefined);
      if (a.place === "desk" && a.pose === "typing" && desk !== undefined) deskAgents.add(desk);
      if (override !== undefined) {
        go(a.id, override.tile, override.frame);
        bubble(a.id, override.bubble ?? a.bubble);
        continue;
      }
      const target = targetOf(a, index);
      // Chai on a sofa seat; on the lounge's other tiles it stands (R4).
      const frame =
        a.place === "lounge" && target !== undefined && !onSofa(target)
          ? "down-stand"
          : frameFor(a);
      if (target !== undefined) go(a.id, target, frame);
      bubble(a.id, a.bubble);
    }
    // Monitors show work only where someone is typing (§2.1 working).
    const l = stage.layout();
    for (let i = 0; i < l.desks.length; i += 1) stage.setMonitor(i, deskAgents.has(i));
    const inScene = new Set(s.agents.map((a) => a.id));
    for (const id of [...bubbleSprites.keys()]) {
      if (!inScene.has(id) || !stage.has(id)) bubble(id, undefined);
    }
    // A turned chair goes with its agent (stopped while offline): the desk may be someone else's next.
    for (const id of [...chairs]) {
      if (inScene.has(id) && stage.has(id)) continue;
      chairs.delete(id);
      stage.turnChair(id, false);
    }
  };

  const placeProps = (s: Scene): void => {
    const l = stage.layout();
    // Gate lamps over the gates' own arches (shown only when lit).
    const gateSpot: Record<GateName, Point> = {
      qa: l.spots.qaGate,
      security: l.spots.securityGate,
      review: l.spots.reviewGate,
    };
    for (const gate of GATES) {
      const lamp = s.lamps[gate];
      let sprite = lamps.get(gate);
      if (sprite === undefined) {
        sprite = new Sprite();
        lamps.set(gate, sprite);
        stage.props.addChild(sprite);
      }
      sprite.visible = lamp !== "off";
      if (lamp !== "off") sprite.texture = textures.frame(`prop:gate:${lamp}`);
      sprite.position.set(gateSpot[gate].x * TILE, (gateSpot[gate].y - 1) * TILE);
    }
    // Whiteboard ticks, one per milestone done (up to eight fit).
    const board = l.furniture.find((f) => f.kind === "whiteboard");
    const shown = board === undefined ? 0 : Math.min(8, s.ticks);
    while (ticks.length < shown) {
      const t = new Sprite(textures.frame("prop:tick"));
      ticks.push(t);
      stage.props.addChild(t);
    }
    ticks.forEach((t, i) => {
      t.visible = i < shown;
      // On the board's lower half (Office v2 hangs the board on the wall above its row, props.ts).
      if (board !== undefined) t.position.set(board.x * TILE + 2 + i * 7, board.y * TILE - 10);
    });
    dot.visible = s.inboxDot;
    dot.position.set(l.spots.inboxDesk.x * TILE + 8, l.spots.inboxDesk.y * TILE - 6);
    const meter = l.furniture.find((f) => f.kind === "costMeter");
    hotMeter.visible = s.costHot && meter !== undefined;
    if (meter !== undefined) hotMeter.position.set(meter.x * TILE, meter.y * TILE);
  };

  const placeParcels = (s: Scene, cues: readonly Cue[]): void => {
    const merged = new Set(cues.filter((c) => c.kind === "merged").map((c) => c.pr));
    const bounced = new Set(cues.filter((c) => c.kind === "bounce").map((c) => c.pr));
    const open = new Set(s.parcels.map((p) => p.pr));
    for (const [pr, parcel] of parcels) {
      // Rolling out to main: the tick removes it when it gets there.
      if (open.has(pr) || parcel.leaving) continue;
      const l = stage.layout();
      const exit = l.belt.at(-1);
      if (merged.has(pr) && exit !== undefined && !stage.reduced()) {
        // Merged: it rolls out along the belt to main.
        parcel.tx = exit.x * TILE;
        parcel.ty = exit.y * TILE - 3;
        parcel.leaving = true;
      } else {
        parcel.sprite.destroy();
        parcels.delete(pr);
      }
    }
    for (const p of s.parcels) {
      const to = parcelAt(p.stage, p.author);
      let parcel = parcels.get(p.pr);
      if (to === undefined) {
        if (parcel !== undefined) parcel.sprite.visible = false;
        continue;
      }
      if (parcel === undefined) {
        // A new PR rolls onto the belt at its start; on the first look it is simply where it is.
        const start = first ? to : (parcelAt("start", undefined) ?? to);
        const sprite = new Sprite(textures.frame("prop:parcel"));
        stage.props.addChild(sprite);
        parcel = { sprite, x: start.x, y: start.y, tx: to.x, ty: to.y, leaving: false };
        parcels.set(p.pr, parcel);
      }
      parcel.sprite.visible = true;
      if (bounced.has(p.pr) && !stage.reduced()) {
        parcel.fly = { fx: parcel.x, fy: parcel.y, t: 0 };
      }
      parcel.tx = to.x;
      parcel.ty = to.y;
      if (stage.reduced()) {
        parcel.x = to.x;
        parcel.y = to.y;
        delete parcel.fly;
      }
      parcel.sprite.position.set(parcel.x, parcel.y);
    }
  };

  const queue = (id: string, o: Override): void => {
    overrides.set(id, [...(overrides.get(id) ?? []), o]);
  };

  /** At its desk now (a reaction never walks it there from the lounge or the door). */
  const atDesk = (id: string): boolean => {
    const a = scene?.agents.find((x) => x.id === id);
    return (a?.place === "desk" || a?.place === "pace") && !stage.walking(id);
  };

  const playCues = (cues: readonly Cue[], before: Scene | undefined): void => {
    const l = stage.layout();
    for (const cue of cues) {
      if (cue.kind === "meet") {
        // PRD ingested: the lead and the PM meet at the whiteboard.
        [cue.lead, cue.pm].forEach((id, i) => {
          const spot = l.spots.whiteboard[i];
          if (id === undefined || spot === undefined || !stage.has(id)) return;
          queue(id, { tile: spot, frame: "up-stand", ms: MEET_MS });
        });
      } else if (cue.kind === "handover") {
        // Task assigned: the lead walks to the dev's desk with a bubble.
        const seat = stage.seatOf(cue.to);
        const by = seat === undefined ? undefined : besideSeat(seat);
        if (by !== undefined && stage.has(cue.lead)) {
          queue(cue.lead, { tile: by, frame: "side-stand", bubble: "talk", ms: HANDOVER_MS });
        }
      } else if (cue.kind === "celebrate") {
        celebrate();
      } else if (cue.kind === "merged") {
        // A PR merged: its author jumps for joy at its desk (R4).
        // The merged PR's parcel is gone from the new scene: its author comes from the one before.
        const author = [...(before?.parcels ?? []), ...(scene?.parcels ?? [])].find(
          (p) => p.pr === cue.pr,
        )?.author;
        const seat = author === undefined ? undefined : stage.seatOf(author);
        if (author !== undefined && seat !== undefined && stage.has(author) && atDesk(author)) {
          queue(author, { tile: seat, frame: "celebrate", ms: REACT_MS });
        }
      } else if (cue.kind === "bounce" && cue.author !== undefined) {
        // A gate sent the PR back: its author scratches its head (R4).
        const seat = stage.seatOf(cue.author);
        if (seat !== undefined && stage.has(cue.author) && atDesk(cue.author)) {
          queue(cue.author, { tile: seat, frame: "scratch", ms: REACT_MS });
        }
      } else if (cue.kind === "arrive" && stage.has(cue.agent) && !stage.reduced()) {
        // Hired: it appears at the front door and walks to its place.
        goals.delete(cue.agent);
        stage.place(cue.agent, l.spots.frontDoor, "up-stand");
      }
    }
  };

  const apply = (next: Scene, cues: readonly Cue[]): void => {
    const before = scene;
    scene = next;
    playCues(cues, before);
    placeAgents(next);
    placeProps(next);
    placeParcels(next, cues);
    first = false;
  };

  return {
    apply,
    refresh() {
      // Who waves changed (the user saw an item): everyone takes the look the scene gives it now.
      if (scene !== undefined) placeAgents(scene);
    },
    settle() {
      if (celebrateLeft > 0) {
        for (const b of bits) b.sprite.destroy();
        bits.length = 0;
        celebrateLeft = 0;
        celebrate();
      }
    },
    summary: () => ({
      bubbles: [...bubbleSprites.values()].filter((s) => s.visible).length,
      parcels: [...parcels.values()].filter((p) => p.sprite.visible).length,
      inboxDot: dot.visible,
      ticks: ticks.filter((t) => t.visible).length,
      costHot: hotMeter.visible,
      lamps: GATES.map((g) =>
        lamps.get(g)?.visible === true ? (scene?.lamps[g] ?? "off") : "off",
      ).join(","),
    }),
    tick(deltaMs) {
      now += deltaMs;
      let moving = false;
      // Overrides that ran out: those agents go back to where the scene puts them.
      let expired = false;
      for (const [id, q] of overrides) {
        const o = q[0];
        if (o === undefined) {
          overrides.delete(id);
          continue;
        }
        o.until ??= now + o.ms;
        if (o.until <= now) {
          // The next queued moment (another hand-over) starts, or it goes back to its place.
          const rest = q.slice(1);
          if (rest.length > 0) overrides.set(id, rest);
          else overrides.delete(id);
          expired = true;
        }
      }
      if (expired && scene !== undefined) placeAgents(scene);
      if (scene !== undefined && !stage.reduced()) {
        // Typing hands and pacing feet (§2.1 working, stuck).
        typeClock += deltaMs;
        if (typeClock >= TYPE_MS) {
          typeClock = 0;
          typeFrame = typeFrame === "type-0" ? "type-1" : "type-0";
          for (const a of scene.agents) {
            if (
              a.place === "desk" &&
              a.pose === "typing" &&
              a.bubble !== "alert" &&
              !overrides.has(a.id)
            ) {
              if (!stage.walking(a.id) && same(stage.tileOf(a.id), stage.seatOf(a.id))) {
                stage.frame(a.id, typeFrame);
              }
            }
          }
        }
        // Waving hands (R4): everyone who waits on the user, in step.
        waveClock += deltaMs;
        if (waveClock >= WAVE_MS) {
          waveClock = 0;
          waveFrame = waveFrame === "wave-0" ? "wave-1" : "wave-0";
          for (const a of scene.agents) {
            if (a.place !== "desk" || a.bubble !== "alert" || overrides.has(a.id)) continue;
            if (!stage.waving(a.id) || stage.walking(a.id)) continue;
            if (same(stage.tileOf(a.id), stage.seatOf(a.id))) stage.frame(a.id, waveFrame);
          }
        }
        paceClock += deltaMs;
        if (paceClock >= PACE_MS) {
          paceClock = 0;
          paceSide = !paceSide;
          for (const a of scene.agents) {
            if (a.place !== "pace" || overrides.has(a.id)) continue;
            const seat = stage.seatOf(a.id);
            const side = seat === undefined ? undefined : besideSeat(seat);
            const to = paceSide ? side : seat;
            // At the desk it scratches its head; beside it, it just stands (R4).
            if (to !== undefined) go(a.id, to, paceSide ? "down-stand" : "scratch");
          }
        }
      }
      // The celebration's confetti falls and fades; the still star stays a few seconds.
      if (celebrateLeft > 0) {
        celebrateLeft -= deltaMs;
        const dt = deltaMs / 1000;
        for (const b of bits) {
          b.vy += 160 * dt;
          b.x += b.vx * dt;
          b.y += b.vy * dt;
          b.sprite.position.set(Math.round(b.x), Math.round(b.y));
          b.sprite.alpha = Math.max(0, celebrateLeft / CELEBRATE_MS);
        }
        moving = true;
        if (celebrateLeft <= 0) {
          for (const b of bits) b.sprite.destroy();
          bits.length = 0;
        }
      }
      if (starLeft > 0) {
        starLeft -= deltaMs;
        if (starLeft <= 0) star.visible = false;
      }
      // Bubbles follow their agents.
      for (const [id, s] of bubbleSprites) {
        const at = stage.drawnAt(id);
        if (at === undefined || !s.visible) continue;
        // Up and to the right of the head, clear of the monitor in front.
        s.position.set(at.x + 7, at.y - 15);
      }
      // Parcels roll along the belt, fly back, or leave.
      const speed = (PARCEL_TILES_PER_SECOND * TILE * deltaMs) / 1000;
      for (const [pr, p] of parcels) {
        if (stage.reduced()) {
          // Reduced motion turned on mid-roll: it is where it is going at once.
          delete p.fly;
          p.x = p.tx;
          p.y = p.ty;
          if (p.leaving) {
            p.sprite.destroy();
            parcels.delete(pr);
            continue;
          }
        }
        if (p.fly !== undefined) {
          p.fly.t = Math.min(1, p.fly.t + deltaMs / FLY_MS);
          const t = p.fly.t;
          p.x = p.fly.fx + (p.tx - p.fly.fx) * t;
          p.y = p.fly.fy + (p.ty - p.fly.fy) * t - Math.sin(Math.PI * t) * TILE * 2;
          if (t >= 1) delete p.fly;
          moving = true;
        } else if (p.x !== p.tx || p.y !== p.ty) {
          const dx = p.tx - p.x;
          const dy = p.ty - p.y;
          const dist = Math.hypot(dx, dy);
          if (dist <= speed) {
            p.x = p.tx;
            p.y = p.ty;
          } else {
            p.x += (dx / dist) * speed;
            p.y += (dy / dist) * speed;
          }
          moving = true;
        } else if (p.leaving) {
          p.sprite.destroy();
          parcels.delete(pr);
          continue;
        }
        p.sprite.position.set(Math.round(p.x), Math.round(p.y));
      }
      return moving;
    },
    destroy() {
      for (const b of bits) b.sprite.destroy();
      bits.length = 0;
      overrides.clear();
      goals.clear();
      for (const p of parcels.values()) p.sprite.destroy();
      parcels.clear();
    },
  };
};
