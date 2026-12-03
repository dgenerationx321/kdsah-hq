import type { LimitsView, LobbySummary } from "@kdsah-hq/shared";
import { runningAgentIds } from "../agents/scheduling.js";
import type { ProjectRegistry } from "./registry.js";
import type { ProjectRuntime } from "./runtime.js";

/** One project's Lobby line (§1.4, ADR 0045), from its projections. */
export const lobbySummary = (runtime: ProjectRuntime, now: Date = new Date()): LobbySummary => {
  const state = runtime.engine.state.bind(runtime.engine);
  const agents = Object.values(state("agents")).filter((a) => a.status !== "stopped");
  const milestones = Object.values(state("milestones"));
  const day = now.toISOString().slice(0, 10);
  return {
    agentsWorking: runningAgentIds(runtime).size,
    agentsTotal: agents.length,
    needsYou: Object.values(state("actions")).filter((a) => a.status === "open").length,
    costTodayUsd: state("costs")[`day:${day}`]?.apiUsd ?? 0,
    milestones: {
      completed: milestones.filter((m) => m.status === "completed").length,
      total: milestones.length,
    },
  };
};

/**
 * Agents running on this machine (§1.4, ADR 0045), for the Lobby and the WebSocket `limits` message:
 * across `projects`, and per AI account. Accounts have no limit of their own yet.
 */
export const limitsView = (
  registry: ProjectRegistry,
  projects: readonly string[],
  machineMax: number,
): LimitsView => {
  const byAccount = new Map<string, number>();
  let running = 0;
  for (const id of projects) {
    const runtime = registry.runtime(id);
    const agents = runtime.engine.state("agents");
    const ids = runningAgentIds(runtime);
    running += ids.size;
    for (const agentId of ids) {
      const accountId = agents[agentId]?.accountId;
      if (accountId !== undefined) byAccount.set(accountId, (byAccount.get(accountId) ?? 0) + 1);
    }
  }
  return {
    machine: { runningAgents: running, maxAgents: machineMax },
    accounts: [...byAccount]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([accountId, runningAgents]) => ({ accountId, runningAgents })),
  };
};
