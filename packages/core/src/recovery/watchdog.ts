import type {
  AgentRow,
  AgentsState,
  TaskRow,
  TaskStatus,
  TasksState,
  WatchdogState,
} from "@kdsah-hq/shared";

/** Task states in which an assignee is expected to be working on it. */
const ACTIVE_WORK: ReadonlySet<TaskStatus> = new Set([
  "assigned",
  "in_progress",
  "checks",
  "gates",
]);

export interface WatchdogDecision {
  kind: "nudge" | "restart" | "escalate";
  agentId: string;
  /** The agent's active task, when it has one. */
  taskId?: string;
  strike: 1 | 2 | 3;
  /** Minutes since the agent's last own activity (or since the wake, after sleep). */
  idleMinutes: number;
  /** The agent was offline (no session): restarts instead of nudges; escalation returns its task. */
  offline: boolean;
}

const MINUTE = 60_000;

/**
 * The watchdog pass (§2.5, ADR 0031), pure. A `working` agent silent for its role's window is nudged
 * (strike 1), a window later restarted (strike 2), a window after that escalated (strike 3). An offline
 * agent with active work is restarted twice, a window apart, then escalated (its task goes back to the
 * queue). Time asleep never counts: idleness is measured from `awakeSince` when that is later. A stuck
 * agent, or one with no row yet, is left alone.
 */
export const scanWatchdog = (input: {
  agents: AgentsState;
  tasks: TasksState;
  watchdog: WatchdogState;
  now: number;
  /** When the machine last woke (or the daemon started): idleness never counts before it. */
  awakeSince: number;
  /** Each role's idle window in minutes (role file `watchdog.idle_minutes`). */
  windowMinutes: (role: AgentRow["role"]) => number;
}): WatchdogDecision[] => {
  const activeTask = new Map<string, TaskRow>();
  for (const task of Object.values(input.tasks)) {
    if (task.assignee !== undefined && ACTIVE_WORK.has(task.status))
      activeTask.set(task.assignee, task);
  }
  const decisions: WatchdogDecision[] = [];
  for (const agent of Object.values(input.agents)) {
    // Offline because the user (or an emergency stop) stopped it: left alone; a lost session is not.
    const offline = agent.status === "offline" && agent.reason !== "user";
    const task = activeTask.get(agent.id);
    if (agent.status !== "working" && !(offline && task !== undefined)) continue;
    if (agent.status === "offline" && !offline) continue;
    const row = input.watchdog[agent.id];
    if (row === undefined || row.strike >= 3) continue;
    const window = input.windowMinutes(agent.role) * MINUTE;
    const since = Math.max(
      Date.parse(row.strikeAt ?? row.lastActivityAt),
      Date.parse(row.lastActivityAt),
      input.awakeSince,
    );
    if (input.now - since < window) continue;
    const strike = (row.strike + 1) as 1 | 2 | 3;
    const kind = strike === 3 ? "escalate" : strike === 2 || offline ? "restart" : "nudge";
    const idleMinutes = Math.floor(
      (input.now - Math.max(Date.parse(row.lastActivityAt), input.awakeSince)) / MINUTE,
    );
    decisions.push({
      kind,
      agentId: agent.id,
      ...(task === undefined ? {} : { taskId: task.id }),
      strike,
      idleMinutes,
      offline,
    });
  }
  return decisions;
};

/**
 * Whether the machine slept between two clock checks (§1.12 "wake detected by a clock gap"): the wall
 * clock moved on much more than the check interval.
 */
export const sleptBetween = (
  previousMs: number,
  nowMs: number,
  intervalMs: number,
  slackMs = 60_000,
): boolean => nowMs - previousMs > intervalMs + slackMs;
