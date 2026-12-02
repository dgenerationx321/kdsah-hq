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
 * The file patterns other agents' tasks hold (ADR 0023): every `files` and `shared` pattern of a task
 * assigned to someone else and still holding its locks. Derived from the tasks projection, so it can
 * never disagree with it; the Phase 2 scheduler takes and releases the same locks on the same events.
 */
export const locksHeldByOthers = (tasks: TasksState, agentId: AgentId | string): string[] => {
  const patterns = new Set<string>();
  for (const task of Object.values(tasks)) {
    if (task.assignee === undefined || task.assignee === agentId) continue;
    if (!HOLDING.has(task.status)) continue;
    for (const pattern of [...task.files, ...task.shared]) patterns.add(pattern);
  }
  return [...patterns];
};
