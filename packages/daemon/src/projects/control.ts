import { overBudget } from "@kdsah-hq/core";
import { HqError, type ProjectSummary } from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../agents/supervisor.js";
import { mintAgentToken } from "../agents/tokens.js";
import { budgetStatus } from "../cost/status.js";
import type { ProjectRegistry } from "./registry.js";

/**
 * Pause, resume and emergency stop (§1.12, §2.3, ADR 0031, ADR 0032 §5), in one place: the UI's
 * routes and Telegram's buttons (ADR 0063) run exactly the same code.
 */

export interface EmergencyStopResult {
  /** Projects whose agents were all stopped (or that run no agents here). */
  stopped: string[];
  /** Projects where some agent could not be stopped (they stay paused; see the daemon log). */
  failed: string[];
}

/**
 * Pauses a project (§1.4, ADR 0073): its agents are stopped and their sandboxes ended, so it frees RAM.
 * A project this daemon runs no agents for is only recorded as paused.
 */
export const pauseProject = async (
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
  projectId: string,
): Promise<ProjectSummary> => {
  const { id } = registry.get(projectId);
  if (supervisor?.isWired(id) === true) await supervisor.pause(id);
  else registry.pause(id);
  return registry.get(id);
};

/** Resumes a project; a spent budget keeps it paused until its limit is raised (ADR 0032 §5). */
export const resumeProject = (
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
  projectId: string,
): ProjectSummary => {
  const { id } = registry.get(projectId);
  const spent = overBudget(budgetStatus(registry.runtime(id), registry.config(id)));
  if (spent !== undefined) {
    throw new HqError(
      "CONFLICT",
      spent === "daily" ? "Today's budget is spent (UTC day)" : "The project budget is spent",
      {
        fix: "Raise the limit in Settings (PUT /api/projects/:id/settings), then resume the project.",
      },
    );
  }
  const summary = registry.resume(id);
  // Agents the pause stopped come back with their work now, not a watchdog window later (ADR 0073).
  if (supervisor?.isWired(id) === true) supervisor.resumed(id);
  return summary;
};

/** A project this daemon runs no agents for: recorded and paused, nothing to stop. */
const stopUnwired = (registry: ProjectRegistry, id: string, scope: "project" | "all"): void => {
  const runtime = registry.runtime(id);
  runtime.store.append({ type: "emergency.stop", scope }, { actor: "user" });
  registry.pause(id, "emergency");
  // Sessions can outlive a daemon restart: whatever still runs loses its token now.
  for (const agent of Object.values(runtime.engine.state("agents"))) {
    if (agent.status === "stopped") continue;
    runtime.store.append(
      {
        type: "agent.state",
        agentId: agent.id,
        status: "offline",
        reason: "project",
        tokenHash: mintAgentToken().tokenHash,
      },
      { actor: "hq" },
    );
  }
};

/**
 * Stops every agent of one project. The event and the pause are recorded first, so nothing is scheduled
 * while agents are being stopped. No passkey: stopping is always safe; resuming is the ordinary resume.
 */
export const emergencyStopProject = async (
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
  projectId: string,
): Promise<EmergencyStopResult> => {
  const { id } = registry.get(projectId);
  if (supervisor?.isWired(id) !== true) {
    stopUnwired(registry, id, "project");
    return { stopped: [id], failed: [] };
  }
  return supervisor.emergencyStop(id);
};

/** Stops every agent of every project. */
export const emergencyStopAll = async (
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
): Promise<EmergencyStopResult> => {
  const unwired = registry
    .list()
    .map((p) => p.id)
    .filter((id) => supervisor?.isWired(id) !== true);
  for (const id of unwired) stopUnwired(registry, id, "all");
  const wired =
    supervisor === undefined ? { stopped: [], failed: [] } : await supervisor.emergencyStop();
  return { stopped: [...unwired, ...wired.stopped], failed: wired.failed };
};
