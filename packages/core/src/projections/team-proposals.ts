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
      case "team.approved": {
        const row = state[e.proposalId];
        if (row === undefined) return state;
        return { ...state, [row.proposalId]: { ...row, approvedEventId: e.id } };
      }
      // An approval appends team.approved and then plan.created in one batch (team-approval.ts), so the
      // plan belongs to the proposal approved by the event just before it.
      case "plan.created": {
        const row = Object.values(state).find((p) => p.approvedEventId === e.id - 1);
        if (row === undefined) return state;
        return {
          ...state,
          [row.proposalId]: { ...row, milestoneIds: e.milestones.map((m) => m.milestoneId) },
        };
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
