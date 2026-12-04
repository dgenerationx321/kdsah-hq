import type {
  ActionRow,
  AgentRow,
  GateRunRow,
  MilestoneRow,
  PullRequestRow,
  SpecRow,
  TaskRow,
} from "@kdsah-hq/shared";

/**
 * The office's director (§1.15 event → animation, §2.1 office looks; ADR 0060): from the project's state
 * it decides what the office shows — where each agent is and how it looks, the parcels on the belt and
 * the gate lamps, the inbox dot, the cost meter, the whiteboard ticks — and, comparing with the state
 * before, the one-off moments to play. Pure: the same states always give the same office, so a replay
 * or a reload shows exactly what the stream says.
 */

/** The slices of the project's state the office reads. */
export interface LifeInput {
  agents: Readonly<
    Record<string, Pick<AgentRow, "id" | "role" | "status" | "reason" | "resetAt" | "createdAt">>
  >;
  tasks: Readonly<Record<string, Pick<TaskRow, "id" | "status" | "assignee" | "prNumber">>>;
  pullRequests: Readonly<Record<string, Pick<PullRequestRow, "number" | "state" | "taskId">>>;
  gateRuns: Readonly<
    Record<
      string,
      Pick<GateRunRow, "prNumber" | "gate" | "round" | "status" | "reset" | "startedAt">
    >
  >;
  actions: Readonly<Record<string, Pick<ActionRow, "status" | "agentId">>>;
  milestones: Readonly<Record<string, Pick<MilestoneRow, "status">>>;
  spec: Pick<SpecRow, "inputs"> | undefined;
  /** Spend is at or past 80 % of a budget (§1.14): the wall cost meter turns red. */
  budgetHot: boolean;
}

/** Where an agent is (§2.1): at its desk, in the chai lounge, pacing, or away (desk empty). */
export type Place = "desk" | "lounge" | "pace" | "away";
/** How it looks there: typing at the monitor, relaxed, or standing. */
export type Pose = "typing" | "idle" | "stand";
/** What floats over its head. */
export type Bubble = "alert" | "key" | "clock";

export interface AgentScene {
  id: string;
  place: Place;
  pose: Pose;
  bubble?: Bubble;
  /** When a pause ends (the lounge clock). */
  resetAt?: string;
}

export type GateName = "qa" | "security" | "review";
export const GATES: readonly GateName[] = ["qa", "security", "review"];
export type Lamp = "off" | "amber" | "green" | "red";

/** Where a PR's parcel is: back at its author's desk, at the belt's start, at a gate, or ready. */
export type ParcelStage = "desk" | "start" | GateName | "ready";

export interface ParcelScene {
  pr: number;
  stage: ParcelStage;
  /** The agent whose task the PR is. */
  author?: string;
}

export interface Scene {
  /** Everyone on the team (stopped agents have left). */
  agents: AgentScene[];
  parcels: ParcelScene[];
  lamps: Record<GateName, Lamp>;
  /** Something waits in the user's Inbox. */
  inboxDot: boolean;
  costHot: boolean;
  /** Milestones done, ticked on the whiteboard. */
  ticks: number;
}

/** One-off moments, from what changed (§1.15). */
export type Cue =
  /** PRD ingested: the lead and the PM meet at the whiteboard. */
  | { kind: "meet"; lead?: string; pm?: string }
  /** Task assigned: the lead walks to the dev's desk with a bubble. */
  | { kind: "handover"; lead: string; to: string }
  /** Gate failed: the parcel flies back to its author's desk. */
  | { kind: "bounce"; pr: number; author?: string }
  /** Merged: the parcel leaves along the belt to `main`. */
  | { kind: "merged"; pr: number }
  /** Hired (team approved): walks in through the door to its desk. */
  | { kind: "arrive"; agent: string }
  /** Stopped: leaves through the door. */
  | { kind: "leave"; agent: string };

const lookOf = (agent: LifeInput["agents"][string], needsUser: boolean): Omit<AgentScene, "id"> => {
  const alert: Pick<AgentScene, "bubble"> = needsUser ? { bubble: "alert" } : {};
  switch (agent.status) {
    case "provisioning":
      return { place: "desk", pose: "stand", ...alert };
    case "signing_in":
      return { place: "desk", pose: "stand", bubble: needsUser ? "alert" : "key" };
    case "working":
      return { place: "desk", pose: "typing", ...alert };
    case "needs_input":
      return { place: "desk", pose: "typing", bubble: "alert" };
    case "paused":
      return {
        place: "lounge",
        pose: "stand",
        bubble: needsUser ? "alert" : "clock",
        ...(agent.resetAt === undefined ? {} : { resetAt: agent.resetAt }),
      };
    case "stuck":
      return { place: "pace", pose: "stand", ...alert };
    case "offline":
      return { place: "away", pose: "stand" };
    case "idle":
    case "stopped":
      return { place: "desk", pose: "idle", ...alert };
  }
};

/** The latest run of each gate for a PR, in its current round (runs the user reset do not count). */
const latestRuns = (input: LifeInput, pr: number): Partial<Record<GateName, Lamp>> => {
  const best: Partial<Record<GateName, { round: number; at: string; status: string }>> = {};
  for (const run of Object.values(input.gateRuns)) {
    if (run.prNumber !== pr || run.gate === "checks" || run.reset === true) continue;
    if (run.status === "cancelled") continue;
    const prev = best[run.gate];
    if (
      prev === undefined ||
      run.round > prev.round ||
      (run.round === prev.round && run.startedAt > prev.at)
    ) {
      best[run.gate] = { round: run.round, at: run.startedAt, status: run.status };
    }
  }
  const lamps: Partial<Record<GateName, Lamp>> = {};
  for (const gate of GATES) {
    const r = best[gate];
    if (r !== undefined) {
      lamps[gate] = r.status === "passed" ? "green" : r.status === "failed" ? "red" : "amber";
    }
  }
  return lamps;
};

const parcelsOf = (input: LifeInput): ParcelScene[] =>
  Object.values(input.pullRequests)
    .filter((pr) => pr.state === "open")
    .sort((a, b) => a.number - b.number)
    .flatMap((pr): ParcelScene[] => {
      const task = pr.taskId === undefined ? undefined : input.tasks[pr.taskId];
      const author = task?.assignee === undefined ? {} : { author: task.assignee };
      switch (task?.status) {
        case "checks":
          return [{ pr: pr.number, stage: "start", ...author }];
        case "gates": {
          const lamps = latestRuns(input, pr.number);
          const at = GATES.find((g) => lamps[g] !== "green");
          return [{ pr: pr.number, stage: at ?? "ready", ...author }];
        }
        case "ready_to_merge":
          return [{ pr: pr.number, stage: "ready", ...author }];
        case "in_progress":
        case "assigned":
        case "blocked":
          // Sent back (checks or a gate failed, changes asked): it waits on its author's desk.
          return [{ pr: pr.number, stage: "desk", ...author }];
        default:
          return [];
      }
    });

/** What the office shows now. */
export const sceneOf = (input: LifeInput): Scene => {
  const waiting = new Set(
    Object.values(input.actions)
      .filter((a) => a.status === "open" && a.agentId !== undefined)
      .map((a) => a.agentId),
  );
  const agents = Object.values(input.agents)
    .filter((a) => a.status !== "stopped")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : 1))
    .map((a) => ({ id: a.id, ...lookOf(a, waiting.has(a.id)) }));
  const parcels = parcelsOf(input);
  const lamps: Record<GateName, Lamp> = { qa: "off", security: "off", review: "off" };
  for (const gate of GATES) {
    // The newest parcel at a gate decides its lamp.
    const here = parcels.filter((p) => p.stage === gate).at(-1);
    if (here !== undefined) lamps[gate] = latestRuns(input, here.pr)[gate] ?? "amber";
  }
  return {
    agents,
    parcels,
    lamps,
    inboxDot: Object.values(input.actions).some((a) => a.status === "open"),
    costHot: input.budgetHot,
    ticks: Object.values(input.milestones).filter((m) => m.status === "completed").length,
  };
};

const leadOf = (input: LifeInput): string | undefined =>
  Object.values(input.agents).find((a) => a.role === "lead" && a.status !== "stopped")?.id;

/**
 * The one-off moments between two states. The first state (`before` undefined) plays none: opening
 * the office shows it as it is, without replaying history.
 */
export const cuesBetween = (before: LifeInput | undefined, after: LifeInput): Cue[] => {
  if (before === undefined) return [];
  const cues: Cue[] = [];
  const lead = leadOf(after);
  // PRD ingested: new input documents.
  if ((after.spec?.inputs.length ?? 0) > (before.spec?.inputs.length ?? 0)) {
    const pm = Object.values(after.agents).find((a) => a.role === "pm" && a.status !== "stopped");
    cues.push({
      kind: "meet",
      ...(lead === undefined ? {} : { lead }),
      ...(pm === undefined ? {} : { pm: pm.id }),
    });
  }
  // Hired and stopped agents.
  for (const a of Object.values(after.agents)) {
    const was = before.agents[a.id];
    if (a.status !== "stopped" && (was === undefined || was.status === "stopped")) {
      cues.push({ kind: "arrive", agent: a.id });
    } else if (a.status === "stopped" && was !== undefined && was.status !== "stopped") {
      cues.push({ kind: "leave", agent: a.id });
    }
  }
  // Task assigned: the lead hands it over (not to itself).
  for (const t of Object.values(after.tasks)) {
    const was = before.tasks[t.id];
    if (
      t.status === "assigned" &&
      t.assignee !== undefined &&
      t.assignee !== lead &&
      lead !== undefined &&
      (was === undefined || was.status === "todo")
    ) {
      cues.push({ kind: "handover", lead, to: t.assignee });
    }
  }
  // Parcels: sent back, or merged.
  const beforeParcels = new Map(parcelsOf(before).map((p) => [p.pr, p]));
  for (const p of parcelsOf(after)) {
    const was = beforeParcels.get(p.pr);
    if (p.stage === "desk" && was !== undefined && was.stage !== "desk") {
      cues.push({
        kind: "bounce",
        pr: p.pr,
        ...(p.author === undefined ? {} : { author: p.author }),
      });
    }
  }
  for (const pr of Object.values(after.pullRequests)) {
    if (pr.state === "merged" && before.pullRequests[String(pr.number)]?.state === "open") {
      cues.push({ kind: "merged", pr: pr.number });
    }
  }
  return cues;
};
