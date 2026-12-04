import type { MilestonesState, TaskId, TaskRow, TasksState } from "@kdsah-hq/shared";
import { currentPosition } from "../plan/milestones.js";
import { patternsOverlap } from "../plan/overlap.js";
import { HOLDING } from "./tick.js";

/**
 * Why a `todo` task is not running yet (ADR 0052), by the scheduler's own rules (`tick`):
 * - `held`: a change to it waits for the plan-change approval (ADR 0036);
 * - `revert`: its revert PR must be merged first (ADR 0042);
 * - `milestone`: an earlier milestone is still open (approval 4, ADR 0040);
 * - `needs`: tasks it needs are not done;
 * - `locked`: another task holds a path it would touch (shared-file locks, ADR 0023);
 * - `ready`: nothing in the plan stops it; it starts when an agent of its role and a slot are free.
 * The first reason that applies is given, in the order the scheduler checks them.
 */
export type WaitReason =
  | { kind: "held" }
  | { kind: "revert"; prNumber: number }
  | { kind: "milestone"; milestoneId: string }
  | { kind: "needs"; tasks: TaskId[] }
  | { kind: "locked"; by: TaskId[] }
  | { kind: "ready" };

const pathsOf = (task: TaskRow): string[] => [...task.files, ...task.shared];

/** The tasks holding a path this task would touch (they keep it from assignment until merged). */
export const lockHolders = (tasks: TasksState, task: TaskRow): TaskId[] => {
  const paths = pathsOf(task);
  return Object.values(tasks)
    .filter(
      (other) =>
        other.id !== task.id &&
        HOLDING.has(other.status) &&
        pathsOf(other).some((p) => paths.some((q) => patternsOverlap(p, q))),
    )
    .map((other) => other.id)
    .sort();
};

/** Why each `todo` task waits, by task id. Other states are not waiting on the plan. */
export const waitReasons = (input: {
  tasks: TasksState;
  milestones: MilestonesState;
  /** Tasks with a pending plan change (the `planChanges` projection's keys). */
  held: ReadonlySet<string>;
}): Record<string, WaitReason> => {
  const upTo = currentPosition(input.milestones);
  const reasons: Record<string, WaitReason> = {};
  for (const task of Object.values(input.tasks)) {
    if (task.status !== "todo") continue;
    const milestone = input.milestones[task.milestoneId];
    const needs = task.needs.filter((need) => input.tasks[need]?.status !== "done");
    const holders = lockHolders(input.tasks, task);
    reasons[task.id] = input.held.has(task.id)
      ? { kind: "held" }
      : task.revertPr !== undefined
        ? { kind: "revert", prNumber: task.revertPr }
        : milestone !== undefined && milestone.position > upTo
          ? {
              kind: "milestone",
              milestoneId: openMilestone(input.milestones, upTo) ?? task.milestoneId,
            }
          : needs.length > 0
            ? { kind: "needs", tasks: needs }
            : holders.length > 0
              ? { kind: "locked", by: holders }
              : { kind: "ready" };
  }
  return reasons;
};

/** The open milestone at the current position (the one a later task waits for). */
const openMilestone = (milestones: MilestonesState, position: number): string | undefined =>
  Object.values(milestones).find((m) => m.status === "open" && m.position === position)?.id;
