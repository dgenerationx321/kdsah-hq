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
