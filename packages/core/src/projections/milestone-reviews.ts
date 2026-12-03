import type { MilestoneReviewsState, Projection, StoredEvent } from "@kdsah-hq/shared";

export type { MilestoneReviewRow, MilestoneReviewsState } from "@kdsah-hq/shared";

/**
 * Milestone reviews (ADR 0040): asked for (`milestone.ready`), waiting for approval 4, sent back, or
 * approved (`milestone.completed`).
 */
export const milestoneReviewsProjection: Projection<MilestoneReviewsState> = {
  name: "milestoneReviews",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "milestone.ready":
        return state[e.milestoneId] === undefined
          ? {
              ...state,
              [e.milestoneId]: { milestoneId: e.milestoneId, status: "ready", version: 0 },
            }
          : state;
      case "milestone.review.submitted":
        return {
          ...state,
          [e.milestoneId]: {
            milestoneId: e.milestoneId,
            status: "waiting",
            version: e.version,
            path: e.path,
            actionId: e.actionId,
          },
        };
      case "milestone.completed": {
        const row = state[e.milestoneId];
        return {
          ...state,
          [e.milestoneId]: { milestoneId: e.milestoneId, version: 0, ...row, status: "approved" },
        };
      }
      case "action.resolved": {
        const row = Object.values(state).find((r) => r.actionId === e.actionId);
        return row !== undefined && e.resolution === "denied"
          ? { ...state, [row.milestoneId]: { ...row, status: "sent_back" } }
          : state;
      }
      default:
        return state;
    }
  },
};
