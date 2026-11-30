import type { ActionsState, Projection, StoredEvent } from "@kdsah-hq/shared";
import { illegal } from "./machines.js";

export type { ActionRow, ActionsState } from "@kdsah-hq/shared";

/** Inbox items (§1.5 `action_items`): created open, resolved exactly once. */
export const actionsProjection: Projection<ActionsState> = {
  name: "actions",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "action.created": {
        if (state[e.actionId] !== undefined)
          throw illegal(`Inbox item ${e.actionId} already exists`);
        return {
          ...state,
          [e.actionId]: {
            id: e.actionId,
            kind: e.kind,
            title: e.title,
            ...(e.body === undefined ? {} : { body: e.body }),
            ...(e.agentId === undefined ? {} : { agentId: e.agentId }),
            ...(e.taskId === undefined ? {} : { taskId: e.taskId }),
            ...(e.prNumber === undefined ? {} : { prNumber: e.prNumber }),
            ...(e.ref === undefined ? {} : { ref: e.ref }),
            status: "open",
            createdAt: e.at,
          },
        };
      }
      case "action.resolved": {
        const row = state[e.actionId];
        if (row === undefined) throw illegal(`Inbox item ${e.actionId} does not exist`);
        if (row.status !== "open") throw illegal(`Inbox item ${e.actionId} is already resolved`);
        return {
          ...state,
          [e.actionId]: { ...row, status: "resolved", resolution: e.resolution, resolvedAt: e.at },
        };
      }
      default:
        return state;
    }
  },
};
