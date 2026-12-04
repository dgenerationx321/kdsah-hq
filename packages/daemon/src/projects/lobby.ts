import { lobbySummary } from "@kdsah-hq/core";
import type { LimitsView, LobbySummary } from "@kdsah-hq/shared";
import { runningAgentIds } from "../agents/scheduling.js";
import type { ProjectRegistry } from "./registry.js";
import type { ProjectRuntime } from "./runtime.js";

/** One project's Lobby line (§1.4, ADR 0045, ADR 0049), from its projections. */
export const lobbyLine = (runtime: ProjectRuntime, now: Date = new Date()): LobbySummary => {
  const state = runtime.engine.state.bind(runtime.engine);
  return lobbySummary(
    {
      agents: state("agents"),
      tasks: state("tasks"),
      actions: state("actions"),
      costs: state("costs"),
      milestones: state("milestones"),
    },
    now,
  );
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
