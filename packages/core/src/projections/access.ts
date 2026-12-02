import type { AccessRequestsState, GrantsState, Projection, StoredEvent } from "@kdsah-hq/shared";
import { illegal } from "./machines.js";

export type {
  AccessRequestRow,
  AccessRequestsState,
  GrantRow,
  GrantsState,
} from "@kdsah-hq/shared";

/**
 * `request_access` calls (§1.7, ADR 0007): pending until the user grants (`access.granted` naming the
 * request) or denies (`action.resolved { denied }` on the request's Inbox item), decided once.
 */
export const accessRequestsProjection: Projection<AccessRequestsState> = {
  name: "accessRequests",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "access.requested": {
        if (state[e.requestId] !== undefined)
          throw illegal(`Access request ${e.requestId} already exists`);
        // One Inbox item per request, so a denial always reaches exactly one request.
        if (Object.values(state).some((r) => r.actionId === e.actionId))
          throw illegal(`Inbox item ${e.actionId} already belongs to another access request`);
        return {
          ...state,
          [e.requestId]: {
            id: e.requestId,
            actionId: e.actionId,
            agentId: e.agentId,
            ...(e.taskId === undefined ? {} : { taskId: e.taskId }),
            kind: e.kind,
            value: e.value,
            reason: e.reason,
            status: "pending",
            requestedAt: e.at,
          },
        };
      }
      case "access.granted": {
        if (e.requestId === undefined) return state;
        const row = state[e.requestId];
        if (row === undefined) throw illegal(`Access request ${e.requestId} does not exist`);
        if (row.status !== "pending")
          throw illegal(`Access request ${e.requestId} was already ${row.status}`);
        if (row.kind !== e.kind || row.value !== e.value)
          throw illegal(
            `Grant ${e.grantId} is for ${e.kind} ${e.value}, but request ${row.id} asked for ${row.kind} ${row.value}`,
          );
        if (e.agentId !== undefined && e.agentId !== row.agentId)
          throw illegal(`Grant ${e.grantId} names ${e.agentId}, but ${row.agentId} asked`);
        return {
          ...state,
          [row.id]: { ...row, status: "granted", grantId: e.grantId, decidedAt: e.at },
        };
      }
      case "action.resolved": {
        if (e.resolution !== "denied") return state;
        const row = Object.values(state).find(
          (r) => r.actionId === e.actionId && r.status === "pending",
        );
        if (row === undefined) return state;
        return { ...state, [row.id]: { ...row, status: "denied", decidedAt: e.at } };
      }
      default:
        return state;
    }
  },
};

/** Grants (§1.7): active from `access.granted` until `access.revoked` (expiry or the user). */
export const grantsProjection: Projection<GrantsState> = {
  name: "grants",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "access.granted": {
        if (state[e.grantId] !== undefined) throw illegal(`Grant ${e.grantId} already exists`);
        return {
          ...state,
          [e.grantId]: {
            id: e.grantId,
            ...(e.requestId === undefined ? {} : { requestId: e.requestId }),
            kind: e.kind,
            value: e.value,
            scope: e.scope,
            ...(e.agentId === undefined ? {} : { agentId: e.agentId }),
            ...(e.expiresAt === undefined ? {} : { expiresAt: e.expiresAt }),
            status: "active",
            grantedAt: e.at,
          },
        };
      }
      case "access.revoked": {
        const row = state[e.grantId];
        if (row === undefined) throw illegal(`Grant ${e.grantId} does not exist`);
        if (row.status === "revoked") throw illegal(`Grant ${e.grantId} was already revoked`);
        if (
          e.reason === "expired" &&
          (row.expiresAt === undefined || Date.parse(e.at) < Date.parse(row.expiresAt))
        )
          throw illegal(
            row.expiresAt === undefined
              ? `Grant ${e.grantId} has no expiry, so it cannot expire`
              : `Grant ${e.grantId} expires at ${row.expiresAt}, not before`,
          );
        return {
          ...state,
          [e.grantId]: { ...row, status: "revoked", revokedReason: e.reason, revokedAt: e.at },
        };
      }
      default:
        return state;
    }
  },
};
