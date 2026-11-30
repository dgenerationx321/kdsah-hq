import { HqError, type TaskStatus } from "@kdsah-hq/shared";

/** States a task can be blocked from or cancelled from (§2.1 "any active task state"). */
export const ACTIVE_TASK_STATES: readonly TaskStatus[] = [
  "todo",
  "assigned",
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
];

/**
 * Moves allowed through a `task.status` event (§2.1, plus `ready_to_merge → in_progress` from
 * ADR 0003). `todo → assigned` happens only through `task.assigned`, and `done → reverted` only
 * through `task.reverted`. `blocked` returns only to the state it came from, or to `todo` when its
 * agent is lost and it was blocked from `assigned`/`in_progress` (checked in `canMoveTask`).
 */
export const TASK_STATUS_MOVES: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  todo: ["blocked", "cancelled"],
  assigned: ["in_progress", "todo", "blocked", "cancelled"],
  in_progress: ["checks", "todo", "blocked", "cancelled"],
  checks: ["in_progress", "gates", "blocked", "cancelled"],
  gates: ["in_progress", "ready_to_merge", "blocked", "cancelled"],
  ready_to_merge: ["done", "in_progress", "blocked", "cancelled"],
  done: [],
  reverted: ["todo"],
  blocked: ["cancelled"],
  cancelled: [],
};

/** Whether `task.status` may move a task from `from` to `to`, given where a blocked task came from. */
export const canMoveTask = (
  from: TaskStatus,
  to: TaskStatus,
  blockedFrom: TaskStatus | undefined,
): boolean =>
  TASK_STATUS_MOVES[from].includes(to) ||
  (from === "blocked" &&
    (to === blockedFrom ||
      // Agent lost while blocked (§2.1): the task still returns to todo.
      (to === "todo" && (blockedFrom === "assigned" || blockedFrom === "in_progress"))));

export const illegal = (message: string): HqError => new HqError("ILLEGAL_TRANSITION", message);

/** Copies `row` without the given optional keys (no `undefined` values, so snapshots stay exact). */
export const without = <T extends object, K extends keyof T>(row: T, ...keys: K[]): Omit<T, K> =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => !(keys as PropertyKey[]).includes(key)),
  ) as Omit<T, K>;
