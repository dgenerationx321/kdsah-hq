import type { ActionRow, GateRunRow, PrState, PullRequestRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";

/** Pure reads for the PRs and gates screen (P3-08 part A). */

export type PrFilter = PrState | "all";

/** PRs newest first (by number: providers number them in order), by state. */
export const prList = (state: ProjectState, filter: PrFilter): PullRequestRow[] =>
  Object.values(state.pullRequests)
    .filter((pr) => filter === "all" || pr.state === filter)
    .sort((a, b) => b.number - a.number);

/** Every run on a PR, checks first, then each review gate by name, each by round (oldest first). */
export const runsOf = (state: ProjectState, prNumber: number): GateRunRow[] =>
  Object.values(state.gateRuns)
    .filter((run) => run.prNumber === prNumber)
    .sort(
      (a, b) =>
        (a.gate === "checks" ? 0 : 1) - (b.gate === "checks" ? 0 : 1) ||
        a.gate.localeCompare(b.gate) ||
        a.round - b.round ||
        a.startedAt.localeCompare(b.startedAt),
    );

/** The open Inbox item about this PR (its merge item or an escalation), if any. */
export const openItemOf = (state: ProjectState, prNumber: number): ActionRow | undefined =>
  Object.values(state.actions).find((a) => a.status === "open" && a.prNumber === prNumber);

/** Who opened it: the agent its task was assigned to, or the branch's owner part. */
export const authorOf = (state: ProjectState, pr: PullRequestRow): string => {
  const task = pr.taskId === undefined ? undefined : state.tasks[pr.taskId];
  const agentId = task?.assignee ?? pr.branch.split("/")[0] ?? "";
  return state.agents[agentId]?.name ?? agentId;
};

/** A revert PR (ADR 0042): the PR a task's revert opened. */
export const isRevertPr = (state: ProjectState, pr: PullRequestRow): boolean =>
  Object.values(state.tasks).some((t) => t.revertPr === pr.number);

/**
 * Whether "Revert this task" applies (§1.12, ADR 0033): the PR is merged, its task is done, and that
 * task is not already waiting for a revert.
 */
export const canRevert = (state: ProjectState, pr: PullRequestRow): boolean => {
  if (pr.state !== "merged" || pr.taskId === undefined) return false;
  const task = state.tasks[pr.taskId];
  return task?.status === "done" && task.revertPr === undefined && !isRevertPr(state, pr);
};

/** Whether HQ's checks ran on the newest push (a newer head still has to be checked). */
export const checkedNewest = (pr: PullRequestRow): boolean =>
  pr.checkedSha !== undefined && pr.checkedSha === pr.headSha;
