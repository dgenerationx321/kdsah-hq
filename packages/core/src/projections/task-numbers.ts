import {
  MilestoneIdSchema,
  type MilestoneId,
  type Projection,
  type StoredEvent,
  type TaskNumbersState,
} from "@kdsah-hq/shared";

export type { TaskNumberRow, TaskNumbersState } from "@kdsah-hq/shared";

/** The number in `M<n>-T<nn>`. */
const numberOf = (taskId: string): number => Number(taskId.slice(taskId.indexOf("-T") + 2));

/** The milestone part of `M<n>-T<nn>`: the ids handed out are keyed by it, whatever milestone the task is in. */
const prefixOf = (taskId: string): MilestoneId =>
  MilestoneIdSchema.parse(taskId.slice(0, taskId.indexOf("-T")));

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
      // Keyed by the id's prefix — what nextTaskId builds on — even if the event names another milestone.
      return raise(state, prefixOf(e.taskId), e.taskId);
    }
    return state;
  },
};
