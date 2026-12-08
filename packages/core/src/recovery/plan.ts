import type {
  AgentId,
  AgentsState,
  TaskId,
  TaskRow,
  TaskStatus,
  TasksState,
} from "@kdsah-hq/shared";

export type RecoveryAction =
  | { kind: "restart"; agentId: AgentId; taskId: TaskId; prompt: string }
  | { kind: "return-task"; taskId: TaskId; from: TaskStatus };

const ACTIVE: readonly TaskStatus[] = [
  "assigned",
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "blocked",
];

/** Which active task an agent resumes first: the work it was furthest into. */
const PRIORITY: readonly TaskStatus[] = [
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "assigned",
  "blocked",
];

/** States in which a dead session means the agent should be restarted (§2.5; provisioning = a restart cut short). */
const RESTARTABLE = ["working", "idle", "needs_input", "provisioning"];

/**
 * Whether an agent with work and no session is restarted: one of the states above, or offline because its
 * session ended without the agent being at fault (ADR 0073):
 * - reason `project`: stopped with its project (a pause or an emergency stop), back once the project runs;
 * - reason `session_lost`: its session ended with HQ (Lite sessions stop when HQ stops) or did not start.
 * Any other offline reason (a sign-in, a rate limit) is left to its own path and the watchdog.
 */
const restartable = (agent: { status: string; reason?: string }): boolean =>
  RESTARTABLE.includes(agent.status) ||
  (agent.status === "offline" && (agent.reason === "project" || agent.reason === "session_lost"));

/** The resume prompt (§2.5): what the agent needs to continue without its old context. */
export const resumePrompt = (task: TaskRow, lastHandoff?: string): string =>
  [
    `You are resuming task ${task.id}: ${task.title}.`,
    `Its status is ${task.status}${task.branch === undefined ? "" : ` and your branch is ${task.branch}`}.`,
    task.prNumber === undefined ? "" : `Pull request #${String(task.prNumber)} is already open.`,
    lastHandoff === undefined ? "" : `Your last handoff said: ${lastHandoff}`,
    "Check git log and the PR before changing anything, then continue where you left off.",
  ]
    .filter((line) => line !== "")
    .join("\n");

/**
 * What to do on daemon start (§2.5, ADR 0006), from projections and which sessions are alive:
 * restart an agent whose session died while it has work; give a task back to `todo` (branch kept) when
 * its agent is gone for good.
 */
export const planRecovery = (
  state: { agents: AgentsState; tasks: TasksState },
  alive: ReadonlyMap<string, boolean>,
  lastHandoff: ReadonlyMap<string, string> = new Map(),
): RecoveryAction[] => {
  const actions: RecoveryAction[] = [];
  /** Per agent, the task its resume prompt is about: the one furthest into active work. */
  const primary = new Map<string, TaskRow>();
  for (const task of Object.values(state.tasks)) {
    if (!ACTIVE.includes(task.status) || task.assignee === undefined) continue;
    const agent = state.agents[task.assignee];
    if (agent === undefined || agent.status === "stopped") {
      if (task.status === "assigned" || task.status === "in_progress") {
        actions.push({ kind: "return-task", taskId: task.id, from: task.status });
      }
      continue;
    }
    const best = primary.get(agent.id);
    if (best === undefined || PRIORITY.indexOf(task.status) < PRIORITY.indexOf(best.status)) {
      primary.set(agent.id, task);
    }
  }
  // At most one restart per agent: each restart rotates the token and replaces the session.
  for (const [agentId, task] of primary) {
    const agent = state.agents[agentId];
    if (agent !== undefined && restartable(agent) && alive.get(agentId) !== true) {
      actions.push({
        kind: "restart",
        agentId: agent.id,
        taskId: task.id,
        prompt: resumePrompt(task, lastHandoff.get(task.id)),
      });
    }
  }
  return actions;
};
