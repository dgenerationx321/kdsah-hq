import type { PlanChangeRow, PlanChangesState, Projection, StoredEvent } from "@kdsah-hq/shared";

export type { PlanChangeRow, PlanChangesState } from "@kdsah-hq/shared";

/** Every reason given for a task's pending change, in order, within the 500-character reason limit. */
const joined = (before: string | undefined, next: string): string => {
  if (before === undefined || before === next) return next;
  const both = `${before}; ${next}`;
  return both.length > 500 ? `${both.slice(0, 499)}…` : both;
};

const without = (state: PlanChangesState, taskId: string): PlanChangesState =>
  Object.fromEntries(Object.entries(state).filter(([id]) => id !== taskId));

/**
 * Changes to approved tasks that have not started, waiting for the plan-change approval (ADR 0025 §5,
 * ADR 0036). Drafting again merges the fields (a cancellation replaces them). A change ends when it is
 * approved (`task.revised`, or the task cancelled) or when its task leaves `todo` any other way.
 */
export const planChangesProjection: Projection<PlanChangesState> = {
  name: "planChanges",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "plan.change.drafted": {
        const before = state[e.taskId];
        const fields = Object.fromEntries(
          Object.entries(e.changes).filter(([, value]) => value !== undefined),
        ) as PlanChangeRow["changes"];
        const row: PlanChangeRow = {
          taskId: e.taskId,
          changes: { ...(before?.cancel === true ? {} : before?.changes), ...fields },
          reason: joined(before?.reason, e.reason),
        };
        return { ...state, [e.taskId]: row };
      }
      case "plan.cancel.drafted":
        return {
          ...state,
          [e.taskId]: { taskId: e.taskId, changes: {}, cancel: true, reason: e.reason },
        };
      case "plan.change.discarded":
      case "task.revised":
      case "task.assigned":
        return state[e.taskId] === undefined ? state : without(state, e.taskId);
      case "task.status":
        // Kept through todo -> blocked -> todo (the task is still held and has not started); ends when
        // the task is cancelled or moves on any other way.
        return state[e.taskId] !== undefined &&
          (e.to === "cancelled" || (e.from === "todo" && e.to !== "blocked"))
          ? without(state, e.taskId)
          : state;
      default:
        return state;
    }
  },
};
