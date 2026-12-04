import {
  lobbySummary,
  runningAgents,
  WORKING,
  type UiProjections,
  type ViewState,
} from "@kdsah-hq/core";
import type {
  ActionRow,
  AgentView,
  LobbySummary,
  ProjectStatusRow,
  PullRequestRow,
  TaskRow,
} from "@kdsah-hq/shared";

/** Pure reads over a project's projections, shared by the Lobby, the HUD and Home (ADR 0049). */

export type ProjectState = ViewState<UiProjections>;

/** The Lobby line and HUD figures, by the same rule as the daemon's project list. */
export const figures = (state: ProjectState, now: Date): LobbySummary =>
  lobbySummary(
    {
      agents: state.agents,
      tasks: state.tasks,
      actions: state.actions,
      costs: state.costs,
      milestones: state.milestones,
    },
    now,
  );

/** Whether the project runs; no row means active since it was created. */
export const projectStatus = (state: ProjectState): ProjectStatusRow | undefined =>
  state.projectStatus.current;

/** The team by hire time, then id (the order `1`–`9` select), without stopped agents. */
export const teamOrder = (state: ProjectState): AgentView[] =>
  Object.values(state.agents)
    .filter((a) => a.status !== "stopped")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

export interface WorkingAgent {
  agent: AgentView;
  /** Its position in the team (1-based), the `1`–`9` key when ≤ 9. */
  position: number;
  task?: TaskRow;
}

export interface TeamMember extends WorkingAgent {
  /** Runs a session right now (the HUD's "working" rule). */
  working: boolean;
}

/** The whole team in `1`–`9` order, each with the task it holds and whether it runs now. */
export const teamNow = (state: ProjectState): TeamMember[] => {
  const running = runningAgents(state.agents, state.tasks);
  const held = heldTasks(state);
  return teamOrder(state).map((agent, i) => {
    const task = held.get(agent.id);
    return {
      agent,
      position: i + 1,
      working: running.has(agent.id),
      ...(task === undefined ? {} : { task }),
    };
  });
};

const heldTasks = (state: ProjectState): Map<string, TaskRow> => {
  const held = new Map<string, TaskRow>();
  for (const task of Object.values(state.tasks)) {
    // The same rule as the "working" count: a task in progress, in checks or in gates.
    if (task.assignee !== undefined && WORKING.has(task.status)) held.set(task.assignee, task);
  }
  return held;
};

/** Agents running a session right now, each with the task it holds. */
export const workingNow = (state: ProjectState): WorkingAgent[] =>
  teamNow(state)
    .filter((m) => m.working)
    .map(({ agent, position, task }) => ({
      agent,
      position,
      ...(task === undefined ? {} : { task }),
    }));

/** Why no agent works, when none does: paused (with the reason), waiting on a rate limit, or idle. */
export type IdleReason =
  | { kind: "paused"; reason: NonNullable<ProjectStatusRow["reason"]> | "user" }
  | { kind: "rateLimit"; resetAt?: string }
  | { kind: "noTeam" }
  | { kind: "idle" };

export const idleReason = (state: ProjectState): IdleReason => {
  const status = projectStatus(state);
  if (status?.status === "paused") return { kind: "paused", reason: status.reason ?? "user" };
  const team = teamOrder(state);
  const limited = team.find((a) => a.reason === "rate_limit");
  if (limited !== undefined) {
    return {
      kind: "rateLimit",
      ...(limited.resetAt === undefined ? {} : { resetAt: limited.resetAt }),
    };
  }
  return team.length === 0 ? { kind: "noTeam" } : { kind: "idle" };
};

/** Open Inbox items, newest first. */
export const waitingForYou = (state: ProjectState): ActionRow[] =>
  Object.values(state.actions)
    .filter((a) => a.status === "open")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));

/** The last merged pull requests, newest first. */
export const recentMerges = (state: ProjectState, count = 5): PullRequestRow[] =>
  Object.values(state.pullRequests)
    .filter((pr) => pr.state === "merged")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number)
    .slice(0, count);

/** Today's daily budget, when the project sets one. */
export const dailyBudget = (state: ProjectState): number | undefined =>
  state.settings.current?.settings.limits.dailyBudgetUsd;
