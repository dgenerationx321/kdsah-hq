import type { AgentId, TaskStatus, TasksState } from "@kdsah-hq/shared";

/**
 * Task states that hold their locks (§1.9: "shared-file locks are taken on assignment and released
 * on merge or abandon"): from assignment until the task is merged (`done`) or abandoned (`cancelled`,
 * or handed back to `todo`). A blocked task keeps them; it may return to work.
 */
const HOLDING: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  "assigned",
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "blocked",
]);

/**
 * The file patterns other agents' tasks hold against this agent (ADR 0023): every `files` and `shared`
 * pattern of a task assigned to someone else, still holding its locks, and assigned **before** this
 * agent's own task — a lock is taken on assignment, so the first holder keeps working and a later task
 * that overlaps waits (never two agents locking each other out). `assignedOrder` gives each task's
 * latest assignment position (its `task.assigned` event id); without it every holder counts. An agent
 * with no task of its own is held off every locked pattern.
 */
export const locksHeldByOthers = (
  tasks: TasksState,
  agentId: AgentId | string,
  assignedOrder?: ReadonlyMap<string, number>,
): string[] => {
  const holding = Object.values(tasks).filter(
    (t) => t.assignee !== undefined && HOLDING.has(t.status),
  );
  const own = holding.find((t) => t.assignee === agentId);
  const ownAt = own === undefined ? Infinity : (assignedOrder?.get(own.id) ?? Infinity);
  const patterns = new Set<string>();
  for (const task of holding) {
    if (task.assignee === agentId) continue;
    const at = assignedOrder?.get(task.id) ?? -Infinity;
    if (assignedOrder !== undefined && at > ownAt) continue; // assigned after ours: it waits
    for (const pattern of [...task.files, ...task.shared]) patterns.add(pattern);
  }
  return [...patterns];
};
