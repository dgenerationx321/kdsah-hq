import {
  GATE_OF_ROLE,
  type ActionRow,
  type AgentRow,
  type GateRunRow,
  type MilestoneRow,
  type PullRequestRow,
  type SpecRow,
  type TaskRow,
} from "@kdsah-hq/shared";

export { nightShade } from "./daylight.js";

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
  tasks: Readonly<
    Record<
      string,
      Pick<
        TaskRow,
        "id" | "status" | "assignee" | "prNumber" | "blockedFrom" | "milestoneId" | "rounds"
      >
    >
  >;
  pullRequests: Readonly<
    Record<string, Pick<PullRequestRow, "number" | "state" | "taskId" | "headSha">>
  >;
  gateRuns: Readonly<
    Record<
      string,
      Pick<GateRunRow, "prNumber" | "gate" | "round" | "status" | "reset" | "startedAt" | "headSha">
    >
  >;
  actions: Readonly<Record<string, Pick<ActionRow, "status" | "agentId">>>;
  milestones: Readonly<Record<string, Pick<MilestoneRow, "id" | "status">>>;
  spec: Pick<SpecRow, "inputs"> | undefined;
  /** Spend is at or past 80 % of a budget (§1.14): the wall cost meter turns red. */
  budgetHot: boolean;
}

/** Where an agent is (§2.1): at its desk, in the chai lounge, pacing, or away (desk empty). */
export type Place = "desk" | "lounge" | "pace" | "away";
/** How it looks there: typing at the monitor, relaxed (turned to the room), or standing at its desk. */
export type Pose = "typing" | "idle" | "stand";
/** What floats over its head: needs the user, signing in, paused until a reset, stuck. */
export type Bubble = "alert" | "key" | "clock" | "stuck";

export interface AgentScene {
  id: string;
  place: Place;
  pose: Pose;
  bubble?: Bubble;
  /** When a pause ends (the lounge clock; shown by the HUD, part B). */
  resetAt?: string;
}

export type GateName = "qa" | "security" | "review";
export const GATES: readonly GateName[] = ["qa", "security", "review"];
/** A lamp's state; each has its own glyph as well as its colour (§1.15: never colour alone). */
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

/** One-off moments, from what changed (§1.15). Leaving is played by the office itself (setTeam). */
export type Cue =
  /** PRD ingested: the lead and the PM meet at the whiteboard. */
  | { kind: "meet"; lead?: string; pm?: string }
  /** Task assigned: the lead walks to the dev's desk with a bubble. */
  | { kind: "handover"; lead: string; to: string }
  /** Checks or a gate failed, or changes were asked: the parcel flies back to its author's desk. */
  | { kind: "bounce"; pr: number; author?: string }
  /** Merged: the parcel leaves along the belt to `main`. */
  | { kind: "merged"; pr: number }
  /** Hired (team approved): walks in through the door to its desk. */
  | { kind: "arrive"; agent: string }
  /** Milestone done: a short celebration at the whiteboard (a still badge with reduced motion). */
  | { kind: "celebrate" }
  /** An achievement was just earned. */
  | { kind: "earned"; achievement: Achievement };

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
      // Waiting on the lead's answer is not waiting for the user (ADR 0087): no alert.
      if (agent.reason === "ask_lead") return { place: "desk", pose: "typing", ...alert };
      return { place: "desk", pose: "typing", bubble: "alert" };
    case "paused":
      return {
        place: "lounge",
        pose: "stand",
        bubble: needsUser ? "alert" : "clock",
        ...(agent.resetAt === undefined ? {} : { resetAt: agent.resetAt }),
      };
    case "stuck":
      // Pacing, and a "?" so it reads the same with reduced motion (no pacing then).
      return { place: "pace", pose: "stand", bubble: needsUser ? "alert" : "stuck" };
    case "offline":
      return { place: "away", pose: "stand" };
    case "idle":
    case "stopped":
      return { place: "desk", pose: "idle", ...alert };
  }
};

/** The gates this team runs: one per gate role on the team (as core's pipeline does, ADR 0030). */
const teamGates = (input: LifeInput): GateName[] => {
  const roles = new Set(
    Object.values(input.agents)
      .filter((a) => a.status !== "stopped")
      .map((a) => a.role),
  );
  return GATES.filter((g) =>
    Object.entries(GATE_OF_ROLE).some(([role, gate]) => gate === g && roles.has(role as never)),
  );
};

/**
 * Each gate's lamp for a PR at its current head: the latest run there in the newest round (runs the
 * user reset, cancelled runs and runs for older pushes do not count). A gate with no run at this head
 * yet is waiting (amber).
 */
const lampsAt = (
  input: LifeInput,
  pr: LifeInput["pullRequests"][string],
  gates: readonly GateName[],
): Record<GateName, Lamp | undefined> => {
  const best: Partial<Record<GateName, { round: number; at: string; status: string }>> = {};
  for (const run of Object.values(input.gateRuns)) {
    if (run.prNumber !== pr.number || run.gate === "checks" || run.reset === true) continue;
    if (run.status === "cancelled") continue;
    if (run.headSha !== undefined && run.headSha !== pr.headSha) continue;
    const prev = best[run.gate];
    if (
      prev === undefined ||
      run.round > prev.round ||
      (run.round === prev.round && run.startedAt > prev.at)
    ) {
      best[run.gate] = { round: run.round, at: run.startedAt, status: run.status };
    }
  }
  const lamps: Record<GateName, Lamp | undefined> = {
    qa: undefined,
    security: undefined,
    review: undefined,
  };
  for (const gate of gates) {
    const r = best[gate];
    lamps[gate] =
      r === undefined
        ? "amber"
        : r.status === "passed"
          ? "green"
          : r.status === "failed"
            ? "red"
            : "amber";
  }
  return lamps;
};

const stageFor = (
  input: LifeInput,
  pr: LifeInput["pullRequests"][string],
  status: TaskRow["status"] | undefined,
  gates: readonly GateName[],
): ParcelStage | undefined => {
  switch (status) {
    case "checks":
      return "start";
    case "gates": {
      const lamps = lampsAt(input, pr, gates);
      return gates.find((g) => lamps[g] !== "green") ?? "ready";
    }
    case "ready_to_merge":
      return "ready";
    case "in_progress":
    case "assigned":
      // Sent back (checks or a gate failed, changes asked): it waits on its author's desk.
      return "desk";
    default:
      return undefined;
  }
};

const parcelsOf = (input: LifeInput): ParcelScene[] => {
  const gates = teamGates(input);
  return (
    Object.values(input.pullRequests)
      // A PR with no task (a revert PR, ADR 0042) carries no parcel.
      .filter((pr) => pr.state === "open" && pr.taskId !== undefined)
      .sort((a, b) => a.number - b.number)
      .flatMap((pr): ParcelScene[] => {
        const task = pr.taskId === undefined ? undefined : input.tasks[pr.taskId];
        // A blocked task waits on the user or another task: its parcel stays where it was.
        const status = task?.status === "blocked" ? task.blockedFrom : task?.status;
        const stage = stageFor(input, pr, status, gates);
        if (stage === undefined) return [];
        return [
          {
            pr: pr.number,
            stage,
            ...(task?.assignee === undefined ? {} : { author: task.assignee }),
          },
        ];
      })
  );
};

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
  const gates = teamGates(input);
  const lamps: Record<GateName, Lamp> = { qa: "off", security: "off", review: "off" };
  for (const gate of GATES) {
    // The newest parcel at a gate decides its lamp.
    const here = parcels.filter((p) => p.stage === gate).at(-1);
    const pr = here === undefined ? undefined : input.pullRequests[String(here.pr)];
    if (pr !== undefined) lamps[gate] = lampsAt(input, pr, gates)[gate] ?? "amber";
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

/** §1.15's achievements. */
export type Achievement = "firstMerge" | "zeroFailureMilestone" | "hundredTasks";
export const ACHIEVEMENTS: readonly Achievement[] = [
  "firstMerge",
  "zeroFailureMilestone",
  "hundredTasks",
];

/**
 * The achievements earned so far, from state alone (§1.15; pure, so they are the same after a reload or
 * a replay): the first PR merged; a milestone done with no failure in any of its tasks — no failed
 * check or gate run on any of their PRs (runs the user reset aside) and no task merged twice (a revert
 * and redo); 100 tasks done.
 */
export const achievementsOf = (input: LifeInput): Achievement[] => {
  const tasks = Object.values(input.tasks);
  const earned: Achievement[] = [];
  if (Object.values(input.pullRequests).some((pr) => pr.state === "merged"))
    earned.push("firstMerge");
  const prsOf = new Map<string, LifeInput["pullRequests"][string][]>();
  for (const pr of Object.values(input.pullRequests)) {
    if (pr.taskId === undefined) continue;
    prsOf.set(pr.taskId, [...(prsOf.get(pr.taskId) ?? []), pr]);
  }
  const failedPrs = new Set(
    Object.values(input.gateRuns)
      .filter((r) => r.status === "failed" && r.reset !== true)
      .map((r) => r.prNumber),
  );
  const clean = Object.values(input.milestones).some((m) => {
    if (m.status !== "completed") return false;
    const own = tasks.filter((t) => t.milestoneId === m.id && t.status !== "cancelled");
    return (
      own.length > 0 &&
      own.every((t) => {
        const prs = prsOf.get(t.id) ?? [];
        return (
          prs.filter((p) => p.state === "merged").length <= 1 &&
          prs.every((p) => !failedPrs.has(p.number))
        );
      })
    );
  });
  if (clean) earned.push("zeroFailureMilestone");
  if (tasks.filter((t) => t.status === "done").length >= 100) earned.push("hundredTasks");
  return earned;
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
  // Hired agents walk in.
  for (const a of Object.values(after.agents)) {
    const was = before.agents[a.id];
    if (a.status !== "stopped" && (was === undefined || was.status === "stopped")) {
      cues.push({ kind: "arrive", agent: a.id });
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
  // Milestone done, and anything newly earned.
  const done = (i: LifeInput): number =>
    Object.values(i.milestones).filter((m) => m.status === "completed").length;
  if (done(after) > done(before)) cues.push({ kind: "celebrate" });
  const had = new Set(achievementsOf(before));
  for (const a of achievementsOf(after)) {
    if (!had.has(a)) cues.push({ kind: "earned", achievement: a });
  }
  return cues;
};
