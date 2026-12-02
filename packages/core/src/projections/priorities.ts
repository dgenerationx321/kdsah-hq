import type { PrioritiesState, Projection, StoredEvent } from "@kdsah-hq/shared";

export type { PrioritiesState, PriorityRow } from "@kdsah-hq/shared";

/**
 * The lead's order for ready tasks (ADR 0027): each `tasks.prioritized` replaces the whole order —
 * the tasks listed get ranks 0, 1, 2…; every task not listed loses its rank.
 */
export const prioritiesProjection: Projection<PrioritiesState> = {
  name: "priorities",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type !== "tasks.prioritized") return state;
    return Object.fromEntries(e.taskIds.map((id, rank) => [id, { id, rank }]));
  },
};
