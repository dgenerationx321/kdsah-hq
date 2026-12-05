import {
  accessRequestsProjection,
  grantsProjection,
  type AccessRequestsState,
  type GrantsState,
} from "./access.js";
import { actionsProjection, type ActionsState } from "./actions.js";
import { agentsProjection, type AgentsState } from "./agents.js";
import { settledWhen, type ProjectionRegistration } from "./engine.js";
import { messagesProjection, type MessageRow, type MessagesState } from "./messages.js";
import { milestonesProjection, type MilestonesState } from "./milestones.js";
import { networkBlockedProjection, type NetworkBlockedState } from "./network-blocked.js";
import { prioritiesProjection, type PrioritiesState } from "./priorities.js";
import { gateRunsProjection, type GateRunsState } from "./gate-runs.js";
import { watchdogProjection, type WatchdogState } from "./watchdog.js";
import {
  costsProjection,
  usageOffsetsProjection,
  type CostsState,
  type UsageOffsetsState,
} from "./costs.js";
import {
  draftMilestonesProjection,
  draftTasksProjection,
  type DraftMilestonesState,
  type DraftTasksState,
} from "./plan-draft.js";
import { signinsProjection, type SigninsState } from "./signins.js";
import { pullRequestsProjection, type PullRequestsState } from "./pull-requests.js";
import { taskNumbersProjection, type TaskNumbersState } from "./task-numbers.js";
import {
  approvedTeamProjection,
  teamProposalsProjection,
  type ApprovedTeamState,
  type TeamProposalsState,
} from "./team-proposals.js";
import { planChangesProjection, type PlanChangesState } from "./plan-changes.js";
import { specProjection, type SpecState } from "./spec.js";
import { milestoneReviewsProjection, type MilestoneReviewsState } from "./milestone-reviews.js";
import { settingsProjection, type SettingsState } from "./settings.js";
import { stackDomainsProjection, type StackDomainsState } from "./stack-domains.js";
import { projectStatusProjection, type ProjectStatusState } from "./project-status.js";
import { tasksProjection, type TasksState } from "./tasks.js";

export * from "./access.js";
export * from "./actions.js";
export * from "./agents.js";
export * from "./engine.js";
export * from "./machines.js";
export * from "./messages.js";
export * from "./milestones.js";
export * from "./network-blocked.js";
export * from "./priorities.js";
export * from "./gate-runs.js";
export * from "./watchdog.js";
export * from "./task-numbers.js";
export * from "./team-proposals.js";
export * from "./plan-changes.js";
export * from "./spec.js";
export * from "./milestone-reviews.js";
export * from "./settings.js";
export * from "./stack-domains.js";
export * from "./project-status.js";
export * from "./costs.js";
export * from "./plan-draft.js";
export * from "./signins.js";
export * from "./pull-requests.js";
export * from "./tasks.js";

/**
 * Every projection HQ runs. Bump a projection's `version` whenever its row shape changes, so an old
 * snapshot is ignored and the projection is replayed from the log.
 */
export const HQ_PROJECTIONS: {
  tasks: ProjectionRegistration<TasksState>;
  agents: ProjectionRegistration<AgentsState>;
  pullRequests: ProjectionRegistration<PullRequestsState>;
  actions: ProjectionRegistration<ActionsState>;
  messages: ProjectionRegistration<MessagesState>;
  accessRequests: ProjectionRegistration<AccessRequestsState>;
  grants: ProjectionRegistration<GrantsState>;
  milestones: ProjectionRegistration<MilestonesState>;
  signins: ProjectionRegistration<SigninsState>;
  draftMilestones: ProjectionRegistration<DraftMilestonesState>;
  draftTasks: ProjectionRegistration<DraftTasksState>;
  priorities: ProjectionRegistration<PrioritiesState>;
  gateRuns: ProjectionRegistration<GateRunsState>;
  watchdog: ProjectionRegistration<WatchdogState>;
  costs: ProjectionRegistration<CostsState>;
  usageOffsets: ProjectionRegistration<UsageOffsetsState>;
  taskNumbers: ProjectionRegistration<TaskNumbersState>;
  teamProposals: ProjectionRegistration<TeamProposalsState>;
  planChanges: ProjectionRegistration<PlanChangesState>;
  approvedTeam: ProjectionRegistration<ApprovedTeamState>;
  spec: ProjectionRegistration<SpecState>;
  milestoneReviews: ProjectionRegistration<MilestoneReviewsState>;
  settings: ProjectionRegistration<SettingsState>;
  projectStatus: ProjectionRegistration<ProjectStatusState>;
  networkBlocked: ProjectionRegistration<NetworkBlockedState>;
  stackDomains: ProjectionRegistration<StackDomainsState>;
} = {
  // v2: rows carry implements and sizeReason (ADR 0036); v3: revertPr (ADR 0042); v4: origin (ADR 0067).
  tasks: { projection: tasksProjection, initial: {}, version: 4 },
  agents: { projection: agentsProjection, initial: {}, version: 1 },
  // v2: rows carry checkedSha.
  pullRequests: { projection: pullRequestsProjection, initial: {}, version: 2 },
  actions: { projection: actionsProjection, initial: {}, version: 1 },
  // Delivered messages, and messages to the user or HQ (never delivered to an agent), are settled:
  // history in the messages table, only the agents' queue in memory (ADR 0008).
  messages: {
    projection: messagesProjection,
    initial: {},
    // v2: rows carry seq.
    version: 2,
    settled: settledWhen<MessageRow>(
      (row) => row.deliveredAt !== undefined || row.toId === "user" || row.toId === "hq",
    ),
  },
  accessRequests: { projection: accessRequestsProjection, initial: {}, version: 1 },
  grants: { projection: grantsProjection, initial: {}, version: 1 },
  milestones: { projection: milestonesProjection, initial: {}, version: 1 },
  signins: { projection: signinsProjection, initial: {}, version: 1 },
  // The lead's draft plan (ADR 0025).
  draftMilestones: { projection: draftMilestonesProjection, initial: {}, version: 1 },
  draftTasks: { projection: draftTasksProjection, initial: {}, version: 1 },
  // The lead's order for ready tasks (ADR 0027).
  priorities: { projection: prioritiesProjection, initial: {}, version: 1 },
  // Gate runs and their reports (ADR 0030).
  // v2: failed runs can be reset (ADR 0041).
  gateRuns: { projection: gateRunsProjection, initial: {}, version: 2 },
  // Each agent's last own activity and watchdog strike (ADR 0031).
  watchdog: { projection: watchdogProjection, initial: {}, version: 1 },
  // Tokens and spend, and where each transcript was read up to (ADR 0032).
  // v2: rows per model (ADR 0055).
  costs: { projection: costsProjection, initial: {}, version: 2 },
  usageOffsets: { projection: usageOffsetsProjection, initial: {}, version: 1 },
  // The highest task number per milestone, so planner ids are never reused (ADR 0025).
  taskNumbers: { projection: taskNumbersProjection, initial: {}, version: 1 },
  // Team proposals and their approval (ADR 0035).
  teamProposals: { projection: teamProposalsProjection, initial: {}, version: 2 },
  // Changes to approved todo tasks waiting for approval (ADR 0036).
  planChanges: { projection: planChangesProjection, initial: {}, version: 1 },
  // The team as last approved, for hiring (ADR 0037).
  approvedTeam: { projection: approvedTeamProjection, initial: {}, version: 1 },
  // The project's input and spec (ADR 0039).
  spec: { projection: specProjection, initial: {}, version: 1 },
  // Milestone reviews (ADR 0040).
  milestoneReviews: { projection: milestoneReviewsProjection, initial: {}, version: 1 },
  // The project's settings (ADR 0043).
  settings: { projection: settingsProjection, initial: {}, version: 1 },
  // Whether the project runs, and why it is paused (ADR 0049).
  projectStatus: { projection: projectStatusProjection, initial: {}, version: 1 },
  // The newest blocked requests, for Settings → Network (ADR 0057).
  networkBlocked: { projection: networkBlockedProjection, initial: {}, version: 1 },
  // Detected stack domains the user allowed or denied (OQ-20, ADR 0065).
  stackDomains: { projection: stackDomainsProjection, initial: {}, version: 1 },
};

export type HqProjections = typeof HQ_PROJECTIONS;

/**
 * The same projections with another snapshot interval (tests use a small one so snapshots are really
 * written and loaded; production keeps each projection's own interval).
 */
export const withSnapshotEvery = (every: number): HqProjections => {
  const entries = Object.entries(HQ_PROJECTIONS).map(([name, registration]) => [
    name,
    { ...registration, projection: { ...registration.projection, snapshotEvery: every } },
  ]);
  return Object.fromEntries(entries) as HqProjections;
};
