import type { MilestonesState, Projection, StoredEvent } from "@kdsah-hq/shared";
import { illegal } from "./machines.js";

export type { MilestoneRow, MilestonesState } from "@kdsah-hq/shared";

/** Milestones (§1.5 `milestones`, §1.9): added by `plan.created`, completed exactly once. */
export const milestonesProjection: Projection<MilestonesState> = {
  name: "milestones",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "plan.created": {
        const next: Record<string, MilestonesState[string]> = { ...state };
        for (const m of e.milestones) {
          if (next[m.milestoneId] !== undefined)
            throw illegal(`Milestone ${m.milestoneId} already exists`);
          next[m.milestoneId] = {
            id: m.milestoneId,
            title: m.title,
            position: m.position,
            acceptance: m.acceptance,
            ...(m.goal === undefined ? {} : { goal: m.goal }),
            status: "open",
          };
        }
        return next;
      }
      case "milestone.completed": {
        const row = state[e.milestoneId];
        if (row === undefined) throw illegal(`Milestone ${e.milestoneId} does not exist`);
        if (row.status === "completed")
          throw illegal(`Milestone ${e.milestoneId} is already completed`);
        return { ...state, [e.milestoneId]: { ...row, status: "completed", completedAt: e.at } };
      }
      default:
        return state;
    }
  },
};
