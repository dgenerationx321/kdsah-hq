import { describe, expect, it } from "vitest";
import { parseEvent, type StoredEvent, type TeamProposalsState } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { teamProposalsProjection } from "./team-proposals.js";

/** Which milestones each approved proposal created, for estimate vs actual (ADR 0055). */

let id = 0;
const ev = (
  type: keyof typeof EVENT_FIXTURES,
  overrides: Record<string, unknown> = {},
): StoredEvent => {
  id += 1;
  return {
    ...parseEvent({ ...EVENT_FIXTURES[type], ...overrides }),
    id,
    at: "2026-12-05T10:00:00.000Z",
    actor: "hq",
  };
};

const after = (events: StoredEvent[]): TeamProposalsState =>
  events.reduce<TeamProposalsState>((s, e) => teamProposalsProjection.apply(s, e), {});

const milestone = (milestoneId: string, position: number) => ({
  milestoneId,
  title: `Milestone ${milestoneId}`,
  position,
  acceptance: ["It works"],
});

const approval = (proposalId: string, actionId: string): StoredEvent[] => [
  ev("action.resolved", { actionId, resolution: "approved" }),
  ev("team.approved", { proposalId, actionId }),
];

describe("teamProposals: the milestones each approval created", () => {
  it("gives each approval the plan appended right after it", () => {
    const state = after([
      ev("team.proposed", { proposalId: "prop_0001", actionId: "act_team01" }),
      ...approval("prop_0001", "act_team01"),
      ev("plan.created", { milestones: [milestone("M1", 0), milestone("M2", 1)] }),
      ev("team.proposed", { proposalId: "prop_0002", actionId: "act_team02" }),
      ...approval("prop_0002", "act_team02"),
      ev("plan.created", { milestones: [milestone("M3", 2)] }),
    ]);
    expect(state.prop_0001?.milestoneIds).toEqual(["M1", "M2"]);
    expect(state.prop_0002?.milestoneIds).toEqual(["M3"]);
  });

  it("an approval with no draft milestones keeps none, and a later plan is not given to it", () => {
    const state = after([
      ev("team.proposed", { proposalId: "prop_0001", actionId: "act_team01" }),
      ...approval("prop_0001", "act_team01"),
      ev("task.created"),
      ev("plan.created", { milestones: [milestone("M9", 9)] }),
    ]);
    expect(state.prop_0001?.milestoneIds).toBeUndefined();
  });
});
