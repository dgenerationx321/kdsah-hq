import type { ActionRow, GateRunRow, PrState, PullRequestRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";

/** Pure reads for the PRs and gates screen (P3-08 part A). */

export type PrFilter = PrState | "all";

/**
 * PRs newest first (by number: providers number them in order), by state. ("Closed" is the spec's
 * state; no flow closes a PR yet, so that filter stays empty until one does.)
 */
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

/**
 * Who opened it: the agent named by its own branch (`<agent>/<task>-…`), when HQ knows that agent;
 * undefined for a PR HQ opened itself (a revert) or one from elsewhere.
 */
export const authorOf = (state: ProjectState, pr: PullRequestRow): string | undefined => {
  const slash = pr.branch.indexOf("/");
  if (slash <= 0) return undefined;
  return state.agents[pr.branch.slice(0, slash)]?.name;
};

/**
 * The task a revert PR takes back out (ADR 0042), from its merge item's `ref` (`revert:<task>:<head>`),
 * which stays after the item is decided — so the PR keeps saying it is a revert once merged.
 */
export const revertedTask = (state: ProjectState, pr: PullRequestRow): string | undefined => {
  const item = Object.values(state.actions).find(
    (a) => a.kind === "merge" && a.prNumber === pr.number && a.ref?.startsWith("revert:") === true,
  );
  return item?.ref?.split(":")[1];
};

/** A revert PR (ADR 0042). */
export const isRevertPr = (state: ProjectState, pr: PullRequestRow): boolean =>
  revertedTask(state, pr) !== undefined;

/**
 * Whether "Revert this task" applies (§1.12, ADR 0033): the PR is merged, its task is done, and this PR
 * is the one the task was done with (HQ reverts `task.prNumber`: an older PR of a task redone after a
 * revert must not offer to revert the newer one).
 */
export const canRevert = (state: ProjectState, pr: PullRequestRow): boolean => {
  if (pr.state !== "merged" || pr.taskId === undefined || isRevertPr(state, pr)) return false;
  const task = state.tasks[pr.taskId];
  return task?.status === "done" && task.prNumber === pr.number;
};

/** Whether HQ's checks ran on the newest push (a newer head still has to be checked). */
export const checkedNewest = (pr: PullRequestRow): boolean =>
  pr.checkedSha !== undefined && pr.checkedSha === pr.headSha;
