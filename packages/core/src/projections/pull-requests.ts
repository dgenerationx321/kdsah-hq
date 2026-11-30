import type { Projection, StoredEvent } from "@kdsah-hq/shared";
import { illegal } from "./machines.js";

export type { PullRequestRow, PullRequestsState } from "@kdsah-hq/shared";
import type { PullRequestsState } from "@kdsah-hq/shared";

/** PRs: opened (or a new push to an open PR), then merged exactly once. */
export const pullRequestsProjection: Projection<PullRequestsState> = {
  name: "pullRequests",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "pr.opened": {
        const key = String(e.prNumber);
        const row = state[key];
        if (row !== undefined && row.state !== "open") {
          throw illegal(`PR #${key} is ${row.state}; it cannot be opened again`);
        }
        // A new push reuses pr.opened, possibly without the task link; keep the one we have.
        const taskId = e.taskId ?? row?.taskId;
        return {
          ...state,
          [key]: {
            number: e.prNumber,
            ...(taskId === undefined ? {} : { taskId }),
            branch: e.branch,
            title: e.title,
            state: "open",
            headSha: e.headSha,
            openedAt: row?.openedAt ?? e.at,
            updatedAt: e.at,
          },
        };
      }
      case "gate.passed":
      case "gate.failed": {
        // Remember which head the checks ran on, so an unchecked head is never merged or skipped.
        if (e.gate !== "checks") return state;
        const key = String(e.prNumber);
        const row = state[key];
        if (row === undefined) return state;
        return { ...state, [key]: { ...row, checkedSha: row.headSha, updatedAt: e.at } };
      }
      case "pr.merged": {
        const key = String(e.prNumber);
        const row = state[key];
        if (row === undefined) throw illegal(`PR #${key} does not exist`);
        if (row.state !== "open") throw illegal(`PR #${key} is ${row.state}; it cannot be merged`);
        return {
          ...state,
          [key]: { ...row, state: "merged", mergeSha: e.mergeSha, updatedAt: e.at },
        };
      }
      default:
        return state;
    }
  },
};
