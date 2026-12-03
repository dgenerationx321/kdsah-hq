import { describe, expect, it } from "vitest";
import {
  parseEvent,
  proposeTeam,
  updateTask,
  type HqEvent,
  type StoredEvent,
  type TeamProposalRow,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { HQ_PROJECTIONS } from "../projections/index.js";
import { tick } from "../scheduler/tick.js";
import { reviseTask } from "./planner.js";
import { approveTeamOutcome, proposeTeamOutcome, type TeamContext } from "./team-approval.js";
import { validatePlan } from "./validate-plan.js";

/** P2-08b: changes to approved todo tasks through the plan-change approval (ADR 0025 §5, ADR 0036). */

type State = TeamContext["state"];
const NAMES = [
  "milestones",
  "draftMilestones",
  "tasks",
  "draftTasks",
  "taskNumbers",
  "teamProposals",
  "planChanges",
  "agents",
  "priorities",
] as const;

let seq = 0;
const replay = (events: readonly unknown[]): State & Record<string, never> => {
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
  return state as unknown as State & Record<string, never>;
};

let n = 0;
const ids = { next: () => `hq_pc_${String((n += 1))}` };

const task = (id: string, over: Record<string, unknown> = {}) => ({
  type: "task.created",
  taskId: id,
  milestoneId: "M1",
  title: `Build part ${id}`,
  body: "A part of the walking skeleton, small and testable.",
  role: "frontend-dev",
  files: [`web/${id}/**`],
  needs: [],
  size: "S",
  acceptance: ["It renders"],
  shared: [],
  ...over,
});

const BASE: Record<string, unknown>[] = [
  { ...EVENT_FIXTURES["agent.hired"], agentId: "leela", name: "Leela", role: "lead" },
  { ...EVENT_FIXTURES["agent.hired"], agentId: "meera", name: "Meera", role: "frontend-dev" },
  {
    type: "plan.created",
    milestones: [{ milestoneId: "M1", title: "Skeleton", position: 0, acceptance: ["It runs"] }],
  },
  task("M1-T01"),
  task("M1-T02", { needs: ["M1-T01"] }),
];

const PROPOSAL = proposeTeam.parse({
  reason: "Same team; only the plan for M1 changes after review.",
  agents: [{ role: "frontend-dev", cli: "claude", why: "Builds the pages" }],
  parallelMax: 1,
  estimate: { milestones: 1, tokensByMilestone: ["low"] },
});

const ctx = (events: readonly unknown[]): TeamContext => ({
  state: replay(events),
  catalog: ["lead", "frontend-dev"],
  roleTypes: { lead: "always-on", "frontend-dev": "always-on" },
  machineMax: 6,
  ids,
});

const COPILOT = { mode: "copilot" as const, allowedOnDemandRoles: [], spentTodayUsd: 0 };

const eventsOf = (outcome: { events?: HqEvent[] } | { refused: string }): HqEvent[] => {
  if ("refused" in outcome) throw new Error(outcome.refused);
  return outcome.events ?? [];
};

const change = (taskId: string, fields: Record<string, unknown>) =>
  updateTask.parse({ taskId, reason: "Review asked for it", ...fields });

describe("plan change for approved todo tasks", () => {
  it("drafts a change, merges later ones, and holds the task", () => {
    let log: unknown[] = [...BASE];
    log = [...log, ...eventsOf(reviseTask(replay(log), change("M1-T01", { size: "M" })))];
    log = [
      ...log,
      ...eventsOf(reviseTask(replay(log), change("M1-T01", { files: ["web/home/**"] }))),
    ];
    const state = replay(log);
    expect(state.planChanges["M1-T01"]).toMatchObject({
      changes: { size: "M", files: ["web/home/**"] },
    });
    // The approved task itself is unchanged until the user approves.
    expect(state.tasks["M1-T01"]).toMatchObject({ size: "S", status: "todo" });
    const assignments = tick({
      paused: false,
      tasks: state.tasks,
      // Every agent idle and signed in: only the hold keeps the task back.
      agents: Object.fromEntries(
        Object.entries(state.agents).map(([id, a]) => [id, { ...a, status: "idle" as const }]),
      ),
      milestones: state.milestones,
      priorities: {},
      limits: { machineFree: 4, projectMaxParallel: 3 },
      held: new Set(Object.keys(state.planChanges)),
    });
    expect(assignments).toEqual([]);
  });

  it("refuses a task that has started", () => {
    const state = replay([
      ...BASE,
      { type: "task.assigned", taskId: "M1-T01", agentId: "meera", branch: "meera/M1-T01" },
    ]);
    expect(reviseTask(state, change("M1-T01", { size: "M" }))).toMatchObject({
      refused: "Task M1-T01 has started (assigned); only tasks that have not started can change",
    });
  });

  it("checks the plan as if the changes applied", () => {
    // Cancelling M1-T01 leaves M1-T02 needing a cancelled task.
    const cancel = eventsOf(reviseTask(replay(BASE), change("M1-T01", { remove: true })));
    expect(validatePlan(replay([...BASE, ...cancel])).map((p) => p.message)).toEqual([
      "Task M1-T02 needs M1-T01, which this plan change cancels; change M1-T02's needs too",
    ]);
    // A change that makes two tasks overlap is reported like a draft's.
    const overlap = eventsOf(
      reviseTask(replay(BASE), change("M1-T01", { needs: [], files: ["web/**"] })),
    );
    const extra = [...BASE, task("M1-T03", { files: ["web/x/**"] }), ...overlap];
    expect(validatePlan(replay(extra)).map((p) => p.code)).toContain("overlap-running");
  });

  it("applies on approval: task.revised or cancelled, and the hold ends", () => {
    let log: unknown[] = [...BASE];
    log = [...log, ...eventsOf(reviseTask(replay(log), change("M1-T02", { size: "M" })))];
    log = [
      ...log,
      ...eventsOf(reviseTask(replay(log), change("M1-T02", { title: "Build the second part" }))),
    ];
    const proposed = eventsOf(
      proposeTeamOutcome(ctx(log), PROPOSAL, {
        mode: "copilot",
        allowedOnDemandRoles: [],
        spentTodayUsd: 0,
      }),
    );
    const item = proposed[1];
    expect(item?.type === "action.created" ? item.title : "").toBe("Approve the team and the plan");
    expect(item?.type === "action.created" ? item.body : "").toContain(
      "Changes to approved tasks:\n- M1-T02 Build part M1-T02: change (Review asked for it)\n    size: M\n    title: Build the second part",
    );
    log = [...log, ...proposed];
    const proposedEvent = proposed[0];
    if (proposedEvent?.type !== "team.proposed") throw new Error("no proposal");
    const row: TeamProposalRow = {
      proposalId: proposedEvent.proposalId,
      actionId: proposedEvent.actionId,
      proposal: proposedEvent.proposal,
      status: "open",
      proposedAt: "",
    };
    const approved = eventsOf(approveTeamOutcome(ctx(log), row, undefined, "user"));
    expect(approved.find((e) => e.type === "task.revised")).toMatchObject({
      taskId: "M1-T02",
      changes: { size: "M", title: "Build the second part" },
    });
    const after = replay([...log, ...approved]);
    expect(after.tasks["M1-T02"]).toMatchObject({ size: "M", title: "Build the second part" });
    expect(after.planChanges).toEqual({});
  });

  it("drops a change whose task left todo, and refuses task.revised on a started task", () => {
    const drafted = eventsOf(reviseTask(replay(BASE), change("M1-T01", { size: "M" })));
    const after = replay([
      ...BASE,
      ...drafted,
      { type: "task.status", taskId: "M1-T01", from: "todo", to: "cancelled" },
    ]);
    expect(after.planChanges).toEqual({});
    expect(() =>
      replay([
        ...BASE,
        { type: "task.assigned", taskId: "M1-T01", agentId: "meera", branch: "meera/M1-T01" },
        { type: "task.revised", taskId: "M1-T01", changes: { size: "M" }, reason: "Too late now" },
      ]),
    ).toThrow(/only a todo task can be revised/u);
  });

  it("refuses a todo task that already has a branch from an earlier attempt", () => {
    const state = replay([
      ...BASE,
      { type: "task.assigned", taskId: "M1-T01", agentId: "meera", branch: "meera/M1-T01" },
      { type: "task.status", taskId: "M1-T01", from: "assigned", to: "todo", reason: "agent lost" },
    ]);
    expect(state.tasks["M1-T01"]?.status).toBe("todo");
    expect(reviseTask(state, change("M1-T01", { remove: true }))).toMatchObject({
      refused: "Task M1-T01 has started (todo); only tasks that have not started can change",
    });
  });

  it("checks team coverage with changed roles and without cancelled tasks", () => {
    const toBackend = eventsOf(reviseTask(replay(BASE), change("M1-T02", { role: "backend-dev" })));
    expect(proposeTeamOutcome(ctx([...BASE, ...toBackend]), PROPOSAL, COPILOT)).toMatchObject({
      refused: expect.stringContaining(
        "The plan has backend-dev tasks but the team has no backend-dev",
      ) as string,
    });
    // Cancelling every frontend task: the team no longer needs a frontend dev.
    let log: unknown[] = [...BASE];
    log = [...log, ...eventsOf(reviseTask(replay(log), change("M1-T02", { remove: true })))];
    log = [...log, ...eventsOf(reviseTask(replay(log), change("M1-T01", { remove: true })))];
    const reviewerOnly = proposeTeam.parse({
      ...PROPOSAL,
      agents: [{ role: "reviewer", type: "gate", cli: "claude", why: "Reviews every PR" }],
    });
    const c = ctx(log);
    const outcome = proposeTeamOutcome(
      {
        ...c,
        catalog: [...c.catalog, "reviewer"],
        roleTypes: { ...c.roleTypes, reviewer: "gate" },
      },
      reviewerOnly,
      COPILOT,
    );
    expect(outcome).not.toHaveProperty("refused");
  });

  it("keeps the change and the hold through todo, blocked, todo", () => {
    const drafted = eventsOf(reviseTask(replay(BASE), change("M1-T01", { size: "M" })));
    const after = replay([
      ...BASE,
      ...drafted,
      { type: "task.status", taskId: "M1-T01", from: "todo", to: "blocked" },
      { type: "task.status", taskId: "M1-T01", from: "blocked", to: "todo" },
    ]);
    expect(after.planChanges["M1-T01"]).toMatchObject({ changes: { size: "M" } });
  });

  it("discards a pending change; joins reasons; a change after a cancel replaces it", () => {
    let log: unknown[] = [...BASE];
    log = [...log, ...eventsOf(reviseTask(replay(log), change("M1-T01", { remove: true })))];
    const smaller = updateTask.parse({ taskId: "M1-T01", reason: "Keep it, smaller", size: "M" });
    log = [...log, ...eventsOf(reviseTask(replay(log), smaller))];
    expect(replay(log).planChanges["M1-T01"]).toEqual({
      taskId: "M1-T01",
      changes: { size: "M" },
      reason: "Review asked for it; Keep it, smaller",
    });
    const discard = updateTask.parse({ taskId: "M1-T01", reason: "Not needed", discard: true });
    log = [...log, ...eventsOf(reviseTask(replay(log), discard))];
    expect(replay(log).planChanges).toEqual({});
    expect(reviseTask(replay(log), discard)).toMatchObject({
      refused: "Task M1-T01 has no pending change to discard",
    });
  });
});
