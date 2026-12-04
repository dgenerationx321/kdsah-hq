import type {
  ActionsState,
  AgentsState,
  AgentStatus,
  CostsState,
  LobbySummary,
  MilestonesState,
  TasksState,
} from "@kdsah-hq/shared";
import { WORKING } from "../scheduler/tick.js";

/** Agent states that run a session doing work (the lead and gate agents count too, §1.4). */
export const RUNNING_STATUSES: ReadonlySet<AgentStatus> = new Set<AgentStatus>([
  "provisioning",
  "signing_in",
  "working",
  "needs_input",
  "stuck",
]);

/**
 * The agents that run a session right now (§1.4): in a running state, or holding a task in progress
 * (an idle agent with an assigned task keeps its slot). The machine limit counts these.
 */
export const runningAgents = (agents: AgentsState, tasks: TasksState): Set<string> => {
  const running = new Set<string>(
    Object.values(agents)
      .filter((a) => RUNNING_STATUSES.has(a.status))
      .map((a) => a.id),
  );
  for (const t of Object.values(tasks)) {
    if (WORKING.has(t.status) && t.assignee !== undefined) running.add(t.assignee);
  }
  return running;
};

/** The projections a Lobby line is read from. */
export interface LobbyInput {
  agents: AgentsState;
  tasks: TasksState;
  actions: ActionsState;
  costs: CostsState;
  milestones: MilestonesState;
}

/**
 * One project's Lobby line and HUD figures (§1.4, §1.15, ADR 0049): the daemon's project list and the
 * browser's Lobby and HUD all read it from the same projections, so they never disagree.
 */
export const lobbySummary = (state: LobbyInput, now: Date): LobbySummary => {
  const milestones = Object.values(state.milestones);
  const day = now.toISOString().slice(0, 10);
  return {
    agentsWorking: runningAgents(state.agents, state.tasks).size,
    agentsTotal: Object.values(state.agents).filter((a) => a.status !== "stopped").length,
    needsYou: Object.values(state.actions).filter((a) => a.status === "open").length,
    costTodayUsd: state.costs[`day:${day}`]?.apiUsd ?? 0,
    milestones: {
      completed: milestones.filter((m) => m.status === "completed").length,
      total: milestones.length,
    },
  };
};
