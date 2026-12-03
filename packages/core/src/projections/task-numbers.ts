import type { MilestoneId, Projection, StoredEvent, TaskNumbersState } from "@kdsah-hq/shared";

export type { TaskNumberRow, TaskNumbersState } from "@kdsah-hq/shared";

/** The number in `M<n>-T<nn>`. */
const numberOf = (taskId: string): number => Number(taskId.slice(taskId.indexOf("-T") + 2));

const raise = (state: TaskNumbersState, milestoneId: MilestoneId, taskId: string) => {
  const n = numberOf(taskId);
  const row = state[milestoneId];
  if (row !== undefined && row.highest >= n) return state;
  return { ...state, [milestoneId]: { milestoneId, highest: n } };
};

/**
 * The highest task number per milestone, ever (ADR 0025): drafted or created, never lowered by a removal,
 * so the planner tools never hand out an id twice.
 */
export const taskNumbersProjection: Projection<TaskNumbersState> = {
  name: "taskNumbers",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type === "plan.task.drafted" || e.type === "task.created") {
      return raise(state, e.milestoneId, e.taskId);
    }
    return state;
  },
};
