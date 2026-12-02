import type {
  DraftMilestonesState,
  DraftTask,
  DraftTasksState,
  Projection,
  StoredEvent,
} from "@kdsah-hq/shared";
import { illegal } from "./machines.js";

export type {
  DraftMilestone,
  DraftMilestonesState,
  DraftTask,
  DraftTasksState,
} from "@kdsah-hq/shared";

const without = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/**
 * The milestones of the lead's draft plan (ADR 0025). Approval records `plan.created`, and each approved
 * milestone leaves the draft, so a later re-plan starts from what is still unapproved.
 */
export const draftMilestonesProjection: Projection<DraftMilestonesState> = {
  name: "draftMilestones",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "plan.milestone.drafted":
        return {
          ...state,
          [e.milestoneId]: {
            id: e.milestoneId,
            title: e.title,
            goal: e.goal,
            acceptance: e.acceptance,
            position: e.position,
          },
        };
      case "plan.milestone.removed":
        if (state[e.milestoneId] === undefined) {
          throw illegal(`Draft milestone ${e.milestoneId} does not exist`);
        }
        return without(state, e.milestoneId);
      case "plan.created": {
        let next: Readonly<Record<string, DraftMilestonesState[string]>> = state;
        for (const m of e.milestones) next = without(next, m.milestoneId);
        return next;
      }
      default:
        return state;
    }
  },
};

/**
 * The tasks of the lead's draft plan (ADR 0025): drafted, revised or removed by the planner tools until
 * the user approves team + plan; each `task.created` takes its task out of the draft. Whether a task's
 * milestone exists is checked by the tool (it reads both drafts) before it records the event.
 */
export const draftTasksProjection: Projection<DraftTasksState> = {
  name: "draftTasks",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "plan.task.drafted": {
        if (state[e.taskId] !== undefined) throw illegal(`Draft task ${e.taskId} already exists`);
        const task: DraftTask = {
          id: e.taskId,
          milestoneId: e.milestoneId,
          title: e.title,
          body: e.body,
          role: e.role,
          files: e.files,
          needs: e.needs,
          size: e.size,
          acceptance: e.acceptance,
          shared: e.shared,
          implements: e.implements ?? [],
          ...(e.sizeReason === undefined ? {} : { sizeReason: e.sizeReason }),
        };
        return { ...state, [e.taskId]: task };
      }
      case "plan.task.revised": {
        const task = state[e.taskId];
        if (task === undefined) throw illegal(`Draft task ${e.taskId} does not exist`);
        const changes = Object.fromEntries(
          Object.entries(e.changes).filter(([, value]) => value !== undefined),
        ) as Partial<DraftTask>;
        return { ...state, [e.taskId]: { ...task, ...changes } };
      }
      case "plan.task.removed":
        if (state[e.taskId] === undefined) throw illegal(`Draft task ${e.taskId} does not exist`);
        return without(state, e.taskId);
      case "task.created":
        return state[e.taskId] === undefined ? state : without(state, e.taskId);
      default:
        return state;
    }
  },
};
