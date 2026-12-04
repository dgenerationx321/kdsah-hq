import type { AgentRow, AgentStatus } from "@kdsah-hq/shared";
import { sha256Hex } from "../crypto.js";
import type { ProjectRegistry } from "../projects/registry.js";
import type { ProjectRuntime } from "../projects/runtime.js";

export interface AgentCaller {
  projectId: string;
  agent: AgentRow;
  runtime: ProjectRuntime;
}

/**
 * Who is calling, from the agent's own token only (§1.6, §1.13): the token is hashed and matched to
 * a hired agent. Headers, URLs or tool arguments never decide identity. A stopped agent's token is
 * refused (§2.3).
 */
export const identifyAgent = (
  registry: ProjectRegistry,
  token: string | undefined,
): AgentCaller | undefined => {
  if (token === undefined || token.length < 20) return undefined;
  const tokenHash = sha256Hex(token);
  for (const project of registry.list()) {
    // One project that cannot be opened must not break every other project's agents.
    let runtime: ProjectRuntime;
    try {
      runtime = registry.runtime(project.id);
    } catch {
      continue;
    }
    const agent = Object.values(runtime.engine.state("agents")).find(
      (a) => a.tokenHash === tokenHash,
    );
    if (agent !== undefined) {
      return agent.status === "stopped" ? undefined : { projectId: project.id, agent, runtime };
    }
  }
  return undefined;
};

/** The agent's current task: assigned to it and not finished (§2.1 active states). */
/** The task an agent is working on, if any. */
export const workingTask = (runtime: ProjectRuntime, agentId: string) =>
  Object.values(runtime.engine.state("tasks")).find(
    (task) =>
      task.assignee === agentId &&
      ["assigned", "in_progress", "checks", "gates", "ready_to_merge", "blocked"].includes(
        task.status,
      ),
  );

export const currentTask = (caller: AgentCaller) => workingTask(caller.runtime, caller.agent.id);

/**
 * States a session hook may move an agent out of. paused / needs_input / stuck carry a reason set by
 * HQ (budget, rate limit, watchdog…) that a routine hook must not silently undo.
 */
export const HOOK_MOVABLE: readonly AgentStatus[] = [
  "provisioning",
  "signing_in",
  "idle",
  "working",
  "offline",
  // Flagged by the watchdog (ADR 0031): its own hooks bring it back once it shows life.
  "stuck",
];
