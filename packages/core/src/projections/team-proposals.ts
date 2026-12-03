import type {
  ApprovedTeamState,
  Projection,
  StoredEvent,
  TeamProposalsState,
} from "@kdsah-hq/shared";
import { illegal } from "./machines.js";

export type { TeamProposalRow, TeamProposalsState } from "@kdsah-hq/shared";

/**
 * Team proposals (§1.9, ADR 0035): each `team.proposed`, and its fate when its team item is resolved —
 * approved (as proposed or edited) or sent back to the lead.
 */
export const teamProposalsProjection: Projection<TeamProposalsState> = {
  name: "teamProposals",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "team.proposed":
        if (state[e.proposalId] !== undefined) {
          throw illegal(`Team proposal ${e.proposalId} already exists`);
        }
        return {
          ...state,
          [e.proposalId]: {
            proposalId: e.proposalId,
            actionId: e.actionId,
            proposal: e.proposal,
            status: "open",
            proposedAt: e.at,
          },
        };
      case "action.resolved": {
        const row = Object.values(state).find((p) => p.actionId === e.actionId);
        if (row === undefined) return state;
        const status = e.resolution === "denied" ? "sent_back" : "approved";
        return { ...state, [row.proposalId]: { ...row, status, resolvedAt: e.at } };
      }
      default:
        return state;
    }
  },
};

export type { ApprovedTeamRow, ApprovedTeamState } from "@kdsah-hq/shared";

/** The team as last approved (ADR 0037), under `current`: what hiring reconciles the agents with. */
export const approvedTeamProjection: Projection<ApprovedTeamState> = {
  name: "approvedTeam",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type !== "team.approved") return state;
    return { current: { proposalId: e.proposalId, agents: e.agents, approvedAt: e.at } };
  },
};
