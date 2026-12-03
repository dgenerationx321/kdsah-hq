import type { AgentsState, TaskRow, TasksState } from "@kdsah-hq/shared";

/**
 * Assigned or in-progress tasks whose agent is stopped (or gone): they go back to `todo` with their
 * branch kept (§2.1 "if its agent is lost"). Happens when a task returns to its author after the user
 * stopped that agent (ADR 0044) — a gate sending a PR back, a merge denied.
 */
export const orphanedTasks = (tasks: TasksState, agents: AgentsState): TaskRow[] =>
  Object.values(tasks).filter(
    (t) =>
      (t.status === "assigned" || t.status === "in_progress") &&
      t.assignee !== undefined &&
      (agents[t.assignee] === undefined || agents[t.assignee]?.status === "stopped"),
  );
