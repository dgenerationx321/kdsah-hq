import { describe, expect, it } from "vitest";
import {
  createMilestone,
  createTask,
  parseEvent,
  setPriority,
  updateTask,
  type StoredEvent,
} from "@kdsah-hq/shared";
import { HQ_PROJECTIONS } from "../projections/index.js";
import { draftMilestone, draftTask, prioritize, reviseTask, type PlannerState } from "./planner.js";

/** P2-07: the planner tools' pure decisions (ADR 0025, 0034). */

const NAMES = [
  "milestones",
  "draftMilestones",
  "tasks",
  "draftTasks",
  "taskNumbers",
  "teamProposals",
  "planChanges",
] as const;

/** Replays events through the real projections, as the daemon's engine does. */
const replay = (events: readonly unknown[]): PlannerState => {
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
  return state as unknown as PlannerState;
};

/** Applies a planner outcome's events after `history`, or fails the test with the refusal. */
const after = (history: unknown[], outcome: ReturnType<typeof draftTask>): unknown[] => {
  if ("refused" in outcome) throw new Error(outcome.refused);
  return [...history, ...outcome.events];
};

const M1 = createMilestone.parse({
  milestoneId: "M1",
  title: "Walking skeleton",
  goal: "One page and one route deployed",
  acceptance: ["Home page renders"],
});

const task = (over: Record<string, unknown> = {}) =>
  createTask.parse({
    milestoneId: "M1",
    title: "Add the health route",
    body: "GET /health returns ok so the deploy can be checked.",
    role: "backend-dev",
    files: ["src/health.ts"],
    size: "S",
    acceptance: ["GET /health returns 200"],
    ...over,
  });

describe("draftMilestone", () => {
  it("drafts at the next position and keeps the position when redrafted", () => {
    let log = after([], draftMilestone(replay([]), M1));
    log = after(log, draftMilestone(replay(log), { ...M1, milestoneId: "M2" as never }));
    log = after(log, draftMilestone(replay(log), { ...M1, title: "Skeleton, revised" }));
    const state = replay(log);
    expect(state.draftMilestones.M1).toMatchObject({ position: 0, title: "Skeleton, revised" });
    expect(state.draftMilestones.M2?.position).toBe(1);
  });

  it("refuses to redraft an approved milestone", () => {
    const state = replay([
      {
        type: "plan.created",
        milestones: [{ milestoneId: "M1", title: "Done", position: 0, acceptance: ["x"] }],
      },
    ]);
    const outcome = draftMilestone(state, M1);
    expect(outcome).toMatchObject({
      refused: "Milestone M1 is already approved, so the draft cannot change it",
    });
  });

  it("removes only an empty draft milestone, with a reason", () => {
    let log = after([], draftMilestone(replay([]), M1));
    log = after(log, draftTask(replay(log), task()));
    const remove = createMilestone.parse({ milestoneId: "M1", remove: true, reason: "Not needed" });
    expect(draftMilestone(replay(log), remove)).toMatchObject({
      refused: "Milestone M1 still has draft tasks (M1-T01)",
    });
    log = after(
      log,
      reviseTask(
        replay(log),
        updateTask.parse({ taskId: "M1-T01", reason: "Dropped", remove: true }),
      ),
    );
    log = after(log, draftMilestone(replay(log), remove));
    expect(replay(log).draftMilestones).toEqual({});
    expect(draftMilestone(replay(log), remove)).toMatchObject({
      refused: "Milestone M1 is not in the draft plan",
    });
  });
});

describe("draftTask", () => {
  it("numbers tasks one past the highest ever, never reusing a removed id", () => {
    let log = after([], draftMilestone(replay([]), M1));
    log = after(log, draftTask(replay(log), task()));
    log = after(log, draftTask(replay(log), task({ files: ["src/b.ts"] })));
    log = after(
      log,
      reviseTask(
        replay(log),
        updateTask.parse({ taskId: "M1-T02", reason: "Dropped", remove: true }),
      ),
    );
    const third = draftTask(replay(log), task({ files: ["src/c.ts"] }));
    expect(third).toMatchObject({ taskId: "M1-T03" });
    log = after(log, third);
    expect(Object.keys(replay(log).draftTasks).sort()).toEqual(["M1-T01", "M1-T03"]);
  });

  it("counts approved tasks too, and pads to two digits", () => {
    const state = replay([
      {
        type: "plan.created",
        milestones: [{ milestoneId: "M1", title: "Open", position: 0, acceptance: ["x"] }],
      },
      {
        type: "task.created",
        ...task(),
        taskId: "M1-T11",
      },
    ]);
    expect(draftTask(state, task())).toMatchObject({ taskId: "M1-T12" });
    expect(
      draftTask(
        replay([
          {
            type: "plan.milestone.drafted",
            milestoneId: "M1",
            title: "Skeleton",
            goal: "One page and one route",
            acceptance: ["Home page renders"],
            position: 0,
          },
        ]),
        task(),
      ),
    ).toMatchObject({
      taskId: "M1-T01",
    });
  });

  it("refuses a milestone that is not in the plan or is completed", () => {
    expect(draftTask(replay([]), task())).toMatchObject({
      refused: "Milestone M1 is not in the plan",
      fix: "Create the milestone with create_milestone first.",
    });
    const done = replay([
      {
        type: "plan.created",
        milestones: [{ milestoneId: "M1", title: "Old", position: 0, acceptance: ["x"] }],
      },
      { type: "milestone.completed", milestoneId: "M1" },
    ]);
    expect(draftTask(done, task())).toMatchObject({
      refused: "Milestone M1 is completed, so it takes no new tasks",
    });
  });
});

describe("reviseTask", () => {
  it("changes only the fields given, with the reason", () => {
    let log = after([], draftMilestone(replay([]), M1));
    log = after(log, draftTask(replay(log), task()));
    const outcome = reviseTask(
      replay(log),
      updateTask.parse({ taskId: "M1-T01", reason: "Split the route", size: "M" }),
    );
    expect(outcome).toEqual({
      taskId: "M1-T01",
      events: [
        {
          type: "plan.task.revised",
          taskId: "M1-T01",
          changes: { size: "M" },
          reason: "Split the route",
        },
      ],
    });
    log = after(log, outcome);
    expect(replay(log).draftTasks["M1-T01"]).toMatchObject({
      size: "M",
      title: "Add the health route",
    });
  });

  it("drafts a change to an approved todo task; refuses an unknown one", () => {
    const state = replay([
      {
        type: "plan.created",
        milestones: [{ milestoneId: "M1", title: "Open", position: 0, acceptance: ["x"] }],
      },
      { type: "task.created", ...task(), taskId: "M1-T01" },
    ]);
    const input = updateTask.parse({ taskId: "M1-T01", reason: "Change it", size: "M" });
    // An approved todo task: the change waits for the plan-change approval (ADR 0036).
    expect(reviseTask(state, input)).toEqual({
      taskId: "M1-T01",
      events: [
        {
          type: "plan.change.drafted",
          taskId: "M1-T01",
          changes: { size: "M" },
          reason: "Change it",
        },
      ],
    });
    expect(reviseTask(state, { ...input, taskId: "M1-T09" as never })).toMatchObject({
      refused: "Task M1-T09 is not in the plan",
    });
  });
});

describe("prioritize", () => {
  const state = replay([
    {
      type: "plan.created",
      milestones: [{ milestoneId: "M1", title: "Open", position: 0, acceptance: ["x"] }],
    },
    { type: "task.created", ...task(), taskId: "M1-T01" },
    { type: "task.created", ...task({ files: ["src/b.ts"] }), taskId: "M1-T02" },
    { type: "task.assigned", taskId: "M1-T02", agentId: "meera", branch: "meera/M1-T02" },
    { type: "plan.task.drafted", ...task(), taskId: "M1-T03", milestoneId: "M1" },
  ]);

  it("orders approved tasks that have not started", () => {
    expect(prioritize(state, setPriority.parse({ taskIds: ["M1-T01"] }))).toEqual({
      events: [{ type: "tasks.prioritized", taskIds: ["M1-T01"] }],
    });
  });

  it("refuses started, draft and unknown tasks with the reason", () => {
    expect(prioritize(state, setPriority.parse({ taskIds: ["M1-T02"] }))).toMatchObject({
      refused: "Task M1-T02 is assigned; only tasks that have not started (todo) are ordered",
    });
    expect(prioritize(state, setPriority.parse({ taskIds: ["M1-T03"] }))).toMatchObject({
      refused: "Task M1-T03 is still a draft; only approved tasks are ordered",
    });
    expect(prioritize(state, setPriority.parse({ taskIds: ["M1-T99"] }))).toMatchObject({
      refused: "Task M1-T99 does not exist",
    });
  });
});

describe("the setup test run is not the lead's plan (OQ-32, ADR 0067)", () => {
  const testRun = {
    type: "task.created",
    taskId: "M0-T01",
    milestoneId: "M0",
    title: "Add a line to the README (setup test run)",
    body: "The setup test run: add this exact line to the end of README.md.",
    role: "lead",
    origin: "setup-test-run",
    files: ["README.md"],
    needs: [],
    shared: [],
    size: "S",
    acceptance: ["README.md ends with the line"],
  };

  it("M0 is reserved: the lead plans from M1", () => {
    const outcome = draftMilestone(replay([]), { ...M1, milestoneId: "M0" as never });
    expect(outcome).toMatchObject({ refused: expect.stringContaining("reserved") as unknown });
  });

  it("the lead cannot change or order the test-run task", () => {
    const state = replay([testRun]);
    expect(
      reviseTask(state, { taskId: "M0-T01" as never, files: ["src/**"], reason: "wider" } as never),
    ).toMatchObject({ refused: expect.stringContaining("setup test run") as unknown });
    expect(prioritize(state, { taskIds: ["M0-T01" as never] })).toMatchObject({
      refused: expect.stringContaining("setup test run") as unknown,
    });
  });
});
