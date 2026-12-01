import { actionsProjection, type ActionsState } from "./actions.js";
import { agentsProjection, type AgentsState } from "./agents.js";
import type { ProjectionRegistration } from "./engine.js";
import { pullRequestsProjection, type PullRequestsState } from "./pull-requests.js";
import { tasksProjection, type TasksState } from "./tasks.js";

export * from "./actions.js";
export * from "./agents.js";
export * from "./engine.js";
export * from "./machines.js";
export * from "./pull-requests.js";
export * from "./tasks.js";

/** The projections Phase 0 runs. Bump a `version` whenever that projection's row shape changes. */
export const PHASE0_PROJECTIONS: {
  tasks: ProjectionRegistration<TasksState>;
  agents: ProjectionRegistration<AgentsState>;
  pullRequests: ProjectionRegistration<PullRequestsState>;
  actions: ProjectionRegistration<ActionsState>;
} = {
  tasks: { projection: tasksProjection, initial: {}, version: 1 },
  agents: { projection: agentsProjection, initial: {}, version: 1 },
  // v2: rows carry checkedSha.
  pullRequests: { projection: pullRequestsProjection, initial: {}, version: 2 },
  actions: { projection: actionsProjection, initial: {}, version: 1 },
};

export type Phase0Projections = typeof PHASE0_PROJECTIONS;

/**
 * The same projections with another snapshot interval (tests use a small one so snapshots are really
 * written and loaded; production keeps each projection's own interval).
 */
export const withSnapshotEvery = (every: number): Phase0Projections => ({
  tasks: { ...PHASE0_PROJECTIONS.tasks, projection: { ...tasksProjection, snapshotEvery: every } },
  agents: {
    ...PHASE0_PROJECTIONS.agents,
    projection: { ...agentsProjection, snapshotEvery: every },
  },
  pullRequests: {
    ...PHASE0_PROJECTIONS.pullRequests,
    projection: { ...pullRequestsProjection, snapshotEvery: every },
  },
  actions: {
    ...PHASE0_PROJECTIONS.actions,
    projection: { ...actionsProjection, snapshotEvery: every },
  },
});
