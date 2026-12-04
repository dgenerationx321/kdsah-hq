import { describe, expect, it } from "vitest";
import { UI_PROJECTIONS } from "@kdsah-hq/core";
import type { ActionRow, GateRunRow, TeamProposalRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";
import {
  escalationPayload,
  incompleteNames,
  inboxItems,
  isNotice,
  isRevert,
  latestGateRuns,
  openCounts,
  sendBack,
  specAnswers,
  teamEdited,
  teamEditPayload,
  teamEditRows,
} from "./model.js";

/** The Inbox's pure reads and the payloads its cards send (P3-05 part B). */

const empty = (): ProjectState =>
  Object.fromEntries(
    Object.entries(UI_PROJECTIONS).map(([name, r]) => [name, r.initial]),
  ) as ProjectState;

const action = (over: Partial<ActionRow> & Pick<ActionRow, "id" | "kind">): ActionRow => ({
  title: over.id,
  status: "open",
  createdAt: "2026-12-04T10:00:00.000Z",
  ...over,
});

const withActions = (...rows: ActionRow[]): ProjectState => ({
  ...empty(),
  actions: Object.fromEntries(rows.map((r) => [r.id, r])),
});

describe("the list", () => {
  const state = withActions(
    action({ id: "a1", kind: "question", createdAt: "2026-12-04T09:00:00.000Z" }),
    action({ id: "a2", kind: "merge", createdAt: "2026-12-04T11:00:00.000Z" }),
    action({ id: "a3", kind: "merge", status: "resolved", resolution: "approved" }),
    action({ id: "a4", kind: "budget", createdAt: "2026-12-04T11:00:00.000Z" }),
  );

  it("is newest first (ties by id, newest id first), filtered by status and kinds", () => {
    expect(inboxItems(state, { status: "open", kinds: [] }).map((a) => a.id)).toEqual([
      "a4",
      "a2",
      "a1",
    ]);
    expect(inboxItems(state, { status: "resolved", kinds: [] }).map((a) => a.id)).toEqual(["a3"]);
    expect(inboxItems(state, { status: "all", kinds: ["merge"] }).map((a) => a.id)).toEqual([
      "a2",
      "a3",
    ]);
  });

  it("counts open items per kind", () => {
    expect(openCounts(state)).toEqual({ question: 1, merge: 1, budget: 1 });
  });

  it("knows the items that only inform and the revert merges", () => {
    expect(isNotice(action({ id: "b", kind: "budget" }))).toBe(true);
    expect(isNotice(action({ id: "c", kind: "auth" }))).toBe(true);
    expect(isNotice(action({ id: "d", kind: "escalation", ref: "watchdog:meera:-" }))).toBe(true);
    expect(isNotice(action({ id: "e", kind: "escalation", ref: "M1-T01:qa" }))).toBe(false);
    expect(isRevert(action({ id: "f", kind: "merge", ref: "revert:M1-T01:abc" }))).toBe(true);
    expect(isRevert(action({ id: "g", kind: "merge" }))).toBe(false);
  });
});

describe("gate runs", () => {
  const run = (over: Partial<GateRunRow> & Pick<GateRunRow, "runId" | "gate">): GateRunRow => ({
    prNumber: 7,
    round: 1,
    status: "passed",
    startedAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
    ...over,
  });

  it("keeps each gate's latest round on the PR, checks first", () => {
    const state: ProjectState = {
      ...empty(),
      gateRuns: {
        r1: run({ runId: "r1", gate: "security", status: "failed" }),
        r2: run({ runId: "r2", gate: "security", round: 2, status: "passed" }),
        r3: run({ runId: "r3", gate: "checks" }),
        r4: run({ runId: "r4", gate: "qa", prNumber: 8 }),
      },
    };
    expect(latestGateRuns(state, 7).map((r) => r.runId)).toEqual(["r3", "r2"]);
  });
});

describe("payloads", () => {
  it("answers every spec question, the suggestion when left empty", () => {
    const questions = [
      { id: "Q1", suggestedDefault: "Stripe" },
      { id: "Q2", suggestedDefault: "Yes" },
    ];
    expect(specAnswers(questions, { Q1: "  Razorpay ", Q2: "  " })).toEqual({
      answers: { Q1: "Razorpay", Q2: "Yes" },
    });
  });

  it("sends back only with a comment", () => {
    expect(sendBack("  ")).toBeUndefined();
    expect(sendBack(" Split M2 ")).toEqual({ comment: "Split M2" });
  });

  it("builds a team edit the daemon accepts: kept roles, names only when complete", () => {
    const proposal: TeamProposalRow = {
      proposalId: "p1",
      actionId: "act_team",
      status: "open",
      proposedAt: "2026-12-04T10:00:00.000Z",
      proposal: {
        reason: "Cart and checkout; FE and BE in parallel.",
        parallelMax: 2,
        estimate: { milestones: 2, tokensByMilestone: ["low", "medium"] },
        agents: [
          { role: "frontend-dev", count: 1, cli: "claude", why: "Cart and checkout pages" },
          {
            role: "backend-dev",
            count: 2,
            cli: "codex",
            modelTier: "large",
            why: "Orders API work",
          },
        ],
      },
    };
    const rows = teamEditRows(proposal);
    expect(teamEdited(proposal, rows)).toBe(false);
    const [fe, be] = rows;
    if (fe === undefined || be === undefined) throw new Error("rows");
    const edited = [
      { ...fe, count: 2, names: ["Asha", "Kabir"] },
      { ...be, keep: false },
    ];
    expect(teamEdited(proposal, edited)).toBe(true);
    expect(teamEditPayload(edited)).toEqual({
      agents: [{ role: "frontend-dev", count: 2, cli: "claude", names: ["Asha", "Kabir"] }],
    });
    // One name for two agents: not a change on its own, and refused until every agent has one.
    const half = [
      { ...fe, count: 1 },
      { ...be, names: ["Ravi"] },
    ];
    expect(incompleteNames(half)).toEqual(["backend-dev"]);
    expect(teamEdited(proposal, [fe, { ...be, names: ["Ravi"] }])).toBe(false);
    expect(incompleteNames(edited)).toEqual([]);
    expect(teamEditPayload([{ ...fe, keep: false }])).toBeUndefined();
  });

  it("builds the three escalation choices", () => {
    expect(escalationPayload("send_back", " ")).toBeUndefined();
    expect(escalationPayload("send_back", " Fix the authz check ")).toEqual({
      choice: "send_back",
      note: "Fix the authz check",
    });
    expect(escalationPayload("merge_anyway", "ignored")).toEqual({ choice: "merge_anyway" });
    expect(escalationPayload("abandon", "")).toEqual({ choice: "abandon" });
    expect(escalationPayload("abandon", "Not needed")).toEqual({
      choice: "abandon",
      note: "Not needed",
    });
  });
});
