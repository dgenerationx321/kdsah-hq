import { describe, expect, it } from "vitest";
import {
  parseEvent,
  proposeTeam,
  type AgentsState,
  type HqEvent,
  type StoredEvent,
  type TeamProposalRow,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { HQ_PROJECTIONS } from "../projections/index.js";
import {
  approveTeamOutcome,
  autopilotAllows,
  proposeTeamOutcome,
  sendBackOutcome,
  type AutopilotLimits,
  type TeamContext,
} from "./team-approval.js";
import { validateTeam } from "./validate-team.js";

/** P2-08: team proposal, approval 2, send back, Autopilot (§1.9; ADR 0035). */

const NAMES = [
  "milestones",
  "draftMilestones",
  "tasks",
  "draftTasks",
  "taskNumbers",
  "teamProposals",
  "planChanges",
  "agents",
] as const;

type State = TeamContext["state"];

const replay = (events: readonly unknown[]): State => {
  let seq = 0;
  const stored = events.map((e): StoredEvent => {
    seq += 1;
    return { ...parseEvent(e), id: seq, at: "2026-12-03T10:00:00.000Z", actor: "hq" };
  });
  const state: Record<string, unknown> = {};
  for (const name of NAMES) {
    const reg = HQ_PROJECTIONS[name] as {
      projection: { apply: (s: unknown, e: StoredEvent) => unknown };
      initial: unknown;
    };
    state[name] = stored.reduce((s, e) => reg.projection.apply(s, e), reg.initial);
  }
  return state as unknown as State;
};

let n = 0;
const ids = { next: () => `hq_id_${String((n += 1))}` };

const LEAD = { ...EVENT_FIXTURES["agent.hired"], agentId: "leela", name: "Leela", role: "lead" };

const DRAFT: Record<string, unknown>[] = [
  LEAD,
  {
    type: "plan.milestone.drafted",
    milestoneId: "M1",
    title: "Walking skeleton",
    goal: "One page and one route deployed",
    acceptance: ["Home page renders"],
    position: 0,
  },
  {
    type: "plan.task.drafted",
    taskId: "M1-T01",
    milestoneId: "M1",
    title: "Add the home page",
    body: "A home page so the deploy can be checked by a person.",
    role: "frontend-dev",
    files: ["web/home/**"],
    needs: [],
    size: "S",
    acceptance: ["The home page renders"],
    shared: [],
  },
];

const PROPOSAL = proposeTeam.parse({
  reason: "One page first; a frontend dev and a reviewer are enough.",
  agents: [
    { role: "frontend-dev", cli: "claude", modelTier: "medium", why: "Builds the pages" },
    { role: "reviewer", type: "gate", cli: "claude", why: "Reviews every PR" },
  ],
  parallelMax: 1,
  estimate: { milestones: 1, tokensByMilestone: ["low"] },
});

/** Role types as the role files give them (pm is on-demand, §1.10). */
const ROLE_TYPES = {
  lead: "always-on",
  "frontend-dev": "always-on",
  "backend-dev": "always-on",
  qa: "gate",
  "security-engineer": "gate",
  reviewer: "gate",
  pm: "on-demand",
} as const;

const ctx = (events: readonly unknown[] = DRAFT): TeamContext => ({
  state: replay(events),
  catalog: Object.keys(ROLE_TYPES),
  roleTypes: ROLE_TYPES,
  machineMax: 6,
  ids,
});

const COPILOT: AutopilotLimits = { mode: "copilot", allowedOnDemandRoles: [], spentTodayUsd: 0 };

const eventsOf = (outcome: { events?: HqEvent[] } | { refused: string }): HqEvent[] => {
  if ("refused" in outcome) throw new Error(outcome.refused);
  return outcome.events ?? [];
};

const proposalRow = (events: HqEvent[]): TeamProposalRow => {
  const proposed = events.find((e) => e.type === "team.proposed");
  if (proposed?.type !== "team.proposed") throw new Error("no proposal");
  return {
    proposalId: proposed.proposalId,
    actionId: proposed.actionId,
    proposal: proposed.proposal,
    status: "open",
    proposedAt: "",
  };
};

describe("proposeTeamOutcome", () => {
  it("records the proposal and opens the team item with the plan to approve", () => {
    const outcome = proposeTeamOutcome(ctx(), PROPOSAL, COPILOT);
    const events = eventsOf(outcome);
    expect(events.map((e) => e.type)).toEqual(["team.proposed", "action.created"]);
    const item = events[1];
    expect(item).toMatchObject({ kind: "team", title: "Approve the team and the plan" });
    expect(item?.type === "action.created" ? item.body : "").toContain(
      "- M1 Walking skeleton\n  - M1-T01 Add the home page (frontend-dev, S)",
    );
    expect(outcome).toMatchObject({ autoApproved: false });
  });

  it("refuses while the plan has problems, or the team breaks a rule", () => {
    const withL = DRAFT.map((e) => (e.type === "plan.task.drafted" ? { ...e, size: "L" } : e));
    expect(proposeTeamOutcome(ctx(withL), PROPOSAL, COPILOT)).toMatchObject({
      refused: "The plan still has problems: Task M1-T01 has size L; split it or add a reason",
    });
    const noFrontend = { ...PROPOSAL, agents: PROPOSAL.agents.slice(1), parallelMax: 1 };
    expect(proposeTeamOutcome(ctx(), noFrontend, COPILOT)).toMatchObject({
      refused: expect.stringContaining(
        "The plan has frontend-dev tasks but the team has no frontend-dev",
      ) as string,
    });
  });

  it("refuses while another proposal waits, and freezes nothing else", () => {
    const first = eventsOf(proposeTeamOutcome(ctx(), PROPOSAL, COPILOT));
    expect(proposeTeamOutcome(ctx([...DRAFT, ...first]), PROPOSAL, COPILOT)).toMatchObject({
      refused: "A team proposal is already waiting for the user's decision",
    });
  });

  it("is approved at once by Autopilot inside every limit", () => {
    const limits: AutopilotLimits = {
      mode: "autopilot",
      maxAgents: 3,
      allowedOnDemandRoles: [],
      spentTodayUsd: 0,
    };
    const outcome = proposeTeamOutcome(ctx(), PROPOSAL, limits);
    expect(outcome).toMatchObject({ autoApproved: true });
    const events = eventsOf(outcome);
    expect(events.map((e) => e.type)).toEqual([
      "team.proposed",
      "action.created",
      "action.resolved",
      "team.approved",
      "plan.created",
      "task.created",
      "message.sent",
    ]);
    expect(events[2]).toMatchObject({ resolution: "approved", by: "autopilot" });
    // The approved plan leaves the draft.
    const after = replay([...DRAFT, ...events]);
    expect(after.draftTasks).toEqual({});
    expect(after.tasks["M1-T01"]?.status).toBe("todo");
    expect(after.teamProposals[proposalRow(events).proposalId]?.status).toBe("approved");
  });
});

describe("proposal rules from the review", () => {
  it("refuses a type that contradicts the role file, and a role listed twice", () => {
    const wrongType = {
      ...PROPOSAL,
      agents: [
        ...PROPOSAL.agents,
        {
          role: "pm",
          count: 1,
          type: "always-on" as const,
          cli: "claude" as const,
          why: "Keeps the backlog tidy",
        },
      ],
    };
    expect(proposeTeamOutcome(ctx(), wrongType, COPILOT)).toMatchObject({
      refused: expect.stringContaining(
        "pm's role file says on-demand, not always-on; drop type or set it to on-demand",
      ) as string,
    });
    const twice = {
      ...PROPOSAL,
      agents: [...PROPOSAL.agents, PROPOSAL.agents[1] ?? PROPOSAL.agents[0]],
    };
    expect(proposeTeamOutcome(ctx(), twice as typeof PROPOSAL, COPILOT)).toMatchObject({
      refused: expect.stringContaining(
        "reviewer is listed twice; give each role one line and use count",
      ) as string,
    });
  });

  it("refuses a proposal too long to show whole, rather than cutting the plan", () => {
    const many: Record<string, unknown>[] = [...DRAFT];
    for (let i = 2; i <= 120; i += 1) {
      many.push({
        ...DRAFT[2],
        taskId: `M1-T${String(i).padStart(2, "0")}`,
        title: `Add page number ${String(i)} with a fairly long descriptive title`,
        files: [`web/p${String(i)}/**`],
      });
    }
    expect(proposeTeamOutcome(ctx(many), PROPOSAL, COPILOT)).toMatchObject({
      refused: expect.stringContaining("The proposal is too long for the user to read") as string,
    });
  });

  it("shows the plan before the lead's reason", () => {
    const events = eventsOf(proposeTeamOutcome(ctx(), PROPOSAL, COPILOT));
    const body = events[1]?.type === "action.created" ? (events[1].body ?? "") : "";
    expect(body.indexOf("M1-T01")).toBeLessThan(body.indexOf("Why: "));
  });
});

describe("autopilotAllows", () => {
  const check = validateTeam({
    proposal: PROPOSAL,
    catalog: ["frontend-dev", "reviewer"],
    planRoles: new Set(["frontend-dev"]),
    milestones: new Set(["M1"]),
    machineMax: 6,
    lead: { cli: "claude" },
  });
  const base: AutopilotLimits = {
    mode: "autopilot",
    maxAgents: 3,
    allowedOnDemandRoles: [],
    spentTodayUsd: 0,
  };

  it.each([
    ["copilot mode", { mode: "copilot" as const }],
    ["no maxAgents", { maxAgents: undefined }],
    ["more agents than maxAgents (lead counted)", { maxAgents: 2 }],
    ["daily budget spent", { dailyBudgetUsd: 5, spentTodayUsd: 5 }],
  ])("waits for the user: %s", (_name, over) => {
    const limits = { ...base, ...over } as AutopilotLimits;
    expect(autopilotAllows(limits, PROPOSAL, check, ROLE_TYPES)).toBe(false);
  });

  it("waits for an on-demand role the user did not allow, and for custom roles", () => {
    const onDemand = {
      ...PROPOSAL,
      agents: [
        ...PROPOSAL.agents,
        {
          role: "devops",
          count: 1,
          type: "on-demand" as const,
          cli: "claude" as const,
          why: "Sets up the deploy",
        },
      ],
    };
    expect(autopilotAllows({ ...base, maxAgents: 4 }, onDemand, check, ROLE_TYPES)).toBe(false);
    expect(
      autopilotAllows(
        { ...base, maxAgents: 4, allowedOnDemandRoles: ["devops"] },
        onDemand,
        check,
        ROLE_TYPES,
      ),
    ).toBe(true);
    expect(
      autopilotAllows(base, PROPOSAL, { ...check, customRoles: ["data-eng"] }, ROLE_TYPES),
    ).toBe(false);
  });

  it("reads on-demand from the role file, not from the proposal", () => {
    const pm = (type?: "always-on") => ({
      ...PROPOSAL,
      agents: [
        ...PROPOSAL.agents,
        {
          role: "pm",
          count: 1,
          cli: "claude" as const,
          why: "Keeps the backlog tidy",
          ...(type === undefined ? {} : { type }),
        },
      ],
    });
    expect(autopilotAllows({ ...base, maxAgents: 4 }, pm(), check, ROLE_TYPES)).toBe(false);
    expect(autopilotAllows({ ...base, maxAgents: 4 }, pm("always-on"), check, ROLE_TYPES)).toBe(
      false,
    );
    expect(
      autopilotAllows(
        { ...base, maxAgents: 4, allowedOnDemandRoles: ["pm"] },
        pm(),
        check,
        ROLE_TYPES,
      ),
    ).toBe(true);
  });
});

describe("approveTeamOutcome", () => {
  it("approves with edits: kept roles only, names one per agent", () => {
    const proposed = eventsOf(proposeTeamOutcome(ctx(), PROPOSAL, COPILOT));
    const c = ctx([...DRAFT, ...proposed]);
    const edit = {
      agents: [{ role: "frontend-dev", count: 1, cli: "codex" as const, names: ["Meera"] }],
    };
    const events = eventsOf(approveTeamOutcome(c, proposalRow(proposed), edit, "user"));
    expect(events.find((e) => e.type === "team.approved")).toMatchObject({
      edited: true,
      agents: [
        { role: "frontend-dev", count: 1, cli: "codex", modelTier: "medium", names: ["Meera"] },
      ],
    });
    expect(events[0]).toMatchObject({ resolution: "edited", by: "user" });
  });

  it("refuses an edit that adds a role or leaves the plan uncovered", () => {
    const proposed = eventsOf(proposeTeamOutcome(ctx(), PROPOSAL, COPILOT));
    const c = ctx([...DRAFT, ...proposed]);
    const row = proposalRow(proposed);
    expect(
      approveTeamOutcome(c, row, { agents: [{ role: "qa", count: 1, cli: "claude" }] }, "user"),
    ).toMatchObject({
      refused:
        "qa was not in the proposal; an edit can only keep or change the roles the lead proposed",
    });
    expect(
      approveTeamOutcome(
        c,
        row,
        { agents: [{ role: "reviewer", count: 1, cli: "claude" }] },
        "user",
      ),
    ).toMatchObject({
      refused: expect.stringContaining("The edited team breaks a rule") as string,
    });
  });
});

describe("sendBackOutcome", () => {
  it("resolves the item as denied and tells the lead the comment", () => {
    const proposed = eventsOf(proposeTeamOutcome(ctx(), PROPOSAL, COPILOT));
    const events = eventsOf(sendBackOutcome(ids, proposalRow(proposed), "Add a QA gate"));
    expect(events[0]).toMatchObject({ type: "action.resolved", resolution: "denied" });
    expect(events[1]).toMatchObject({ type: "message.sent", toId: "lead", kind: "decision" });
    const after = replay([...DRAFT, ...proposed, ...events]);
    expect(after.teamProposals[proposalRow(proposed).proposalId]?.status).toBe("sent_back");
    // The draft is the lead's to change again.
    expect(Object.keys(after.draftTasks)).toEqual(["M1-T01"]);
  });
});

describe("agents state stays typed", () => {
  it("replays the lead", () => {
    const agents: AgentsState = replay(DRAFT).agents;
    expect(agents.leela?.role).toBe("lead");
  });
});
