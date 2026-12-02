import { SIZE_WEIGHT, type TaskRow } from "@kdsah-hq/shared";

/**
 * Task progress (§1.9: "computed, never self-reported"): merged task size ÷ total size, over the tasks
 * given (a milestone's, or the project's). Cancelled tasks do not count; 0 when nothing counts.
 */
export const taskProgress = (tasks: readonly TaskRow[]): number => {
  let done = 0;
  let total = 0;
  for (const task of tasks) {
    if (task.status === "cancelled") continue;
    const weight = SIZE_WEIGHT[task.size];
    total += weight;
    if (task.status === "done") done += weight;
  }
  return total === 0 ? 0 : done / total;
};

/** Feature progress (§1.9): passing acceptance tests ÷ total acceptance criteria. */
export const featureProgress = (passing: number, total: number): number =>
  total <= 0 ? 0 : Math.min(1, Math.max(0, passing) / total);
