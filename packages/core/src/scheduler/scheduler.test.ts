import { describe, expect, it } from "vitest";
import type { AgentRow, MilestoneRow, PrioritiesState, TaskRow } from "@kdsah-hq/shared";
import { branchFor, branchSlug, tick, type SchedulerInput } from "./tick.js";

/** P2-05: the scheduler tick (§2.5, ADR 0027), pure. */

const task = (id: string, over: Record<string, unknown> = {}): TaskRow =>
  ({
    id,
    milestoneId: id.split("-")[0] ?? "M1",
    title: `Task ${id}`,
    body: "Something to build.",
    role: "backend-dev",
    files: [`src/${id}.ts`],
    needs: [],
    shared: [],
    size: "S",
    acceptance: ["It works"],
    status: "todo",
    rounds: 0,
    createdAt: "2026-12-03T10:00:00Z",
    updatedAt: "2026-12-03T10:00:00Z",
    ...over,
  }) as unknown as TaskRow;

const agent = (id: string, over: Record<string, unknown> = {}): AgentRow =>
  ({
    id,
    name: id,
    role: "backend-dev",
    cli: "claude-code",
    sandboxMode: "lite",
    status: "idle",
    tokenHash: "x".repeat(64),
    createdAt: "2026-12-03T09:00:00Z",
    ...over,
  }) as unknown as AgentRow;

const milestones = {
  M1: { id: "M1", title: "M1", position: 0, acceptance: [], status: "open" },
  M2: { id: "M2", title: "M2", position: 1, acceptance: [], status: "open" },
} as unknown as Record<string, MilestoneRow>;

const input = (
  tasks: TaskRow[],
  agents: AgentRow[],
  over: Partial<SchedulerInput> = {},
): SchedulerInput => ({
  paused: false,
  tasks: Object.fromEntries(tasks.map((t) => [t.id, t])),
  agents: Object.fromEntries(agents.map((a) => [a.id, a])),
  milestones,
  priorities: {},
  limits: { machineFree: 10, projectMaxParallel: 3 },
  ...over,
});

const pairs = (i: SchedulerInput) => tick(i).map((a) => `${a.taskId}→${a.agentId}`);

describe("scheduler tick (§2.5)", () => {
  it("assigns ready tasks to free agents of the role, with the task branch", () => {
    expect(tick(input([task("M1-T01", { title: "Add cart page" })], [agent("ravi")]))).toEqual([
      { taskId: "M1-T01", agentId: "ravi", branch: "ravi/M1-T01-add-cart-page" },
    ]);
  });

  it("assigns nothing while the project is paused or stopped", () => {
    expect(tick(input([task("M1-T01")], [agent("ravi")], { paused: true }))).toEqual([]);
  });

  it("waits for every need to be done", () => {
    const tasks = [
      task("M1-T01", { status: "in_progress", assignee: "asha" }),
      task("M1-T02", { needs: ["M1-T01"] }),
    ];
    expect(pairs(input(tasks, [agent("ravi")]))).toEqual([]);
    tasks[0] = task("M1-T01", { status: "done", assignee: "asha" });
    expect(pairs(input(tasks, [agent("ravi")]))).toEqual(["M1-T02→ravi"]);
  });

  it("never runs two holders of one path at once (files ∪ shared)", () => {
    const tasks = [
      task("M1-T01", {
        status: "in_progress",
        assignee: "asha",
        files: ["src/a.ts"],
        shared: ["package.json"],
      }),
      task("M1-T02", { files: ["src/b.ts"], shared: ["package.json"] }),
      task("M1-T03", { files: ["src/c.ts"] }),
    ];
    // Agents in hiring order (same moment: by id).
    expect(pairs(input(tasks, [agent("ravi"), agent("kiran")]))).toEqual(["M1-T03→kiran"]);
    // Within one tick: two ready tasks sharing a path never both start.
    const both = [
      task("M1-T01", { shared: ["package.json"] }),
      task("M1-T02", { shared: ["package.json"] }),
    ];
    expect(pairs(input(both, [agent("ravi"), agent("kiran")]))).toEqual(["M1-T01→kiran"]);
  });

  it("orders by milestone, then the lead's priority, then size, then age", () => {
    const tasks = [
      task("M2-T01", { size: "S" }),
      task("M1-T02", { size: "L" }),
      task("M1-T03", { size: "S" }),
      task("M1-T04", { size: "S", createdAt: "2026-12-03T09:00:00Z" }),
    ];
    const one = { limits: { machineFree: 10, projectMaxParallel: 1 } };
    expect(pairs(input(tasks, [agent("ravi")], one))).toEqual(["M1-T04→ravi"]);
    const priorities: PrioritiesState = { "M1-T02": { id: "M1-T02" as never, rank: 0 } };
    expect(pairs(input(tasks, [agent("ravi")], { ...one, priorities }))).toEqual(["M1-T02→ravi"]);
  });

  it("gives an agent one task at a time and only work of its role, to idle signed-in agents", () => {
    const tasks = [task("M1-T01"), task("M1-T02"), task("M1-T03", { role: "frontend-dev" })];
    expect(pairs(input(tasks, [agent("ravi")]))).toEqual(["M1-T01→ravi"]);
    const unavailable = [
      "working",
      "signing_in",
      "paused",
      "offline",
      "stopped",
      "provisioning",
    ].map((status) => agent(`a-${status}`, { status }));
    expect(pairs(input([task("M1-T01")], unavailable))).toEqual([]);
    // Waiting for its merge still counts as having a task.
    const waiting = [
      task("M1-T01", { status: "ready_to_merge", assignee: "ravi" }),
      task("M1-T02"),
    ];
    expect(pairs(input(waiting, [agent("ravi")]))).toEqual([]);
  });

  it("prefers the agent that did a task's needs (warm context)", () => {
    const tasks = [
      task("M1-T01", { status: "done", assignee: "kiran" }),
      task("M1-T02", { needs: ["M1-T01"] }),
    ];
    expect(pairs(input(tasks, [agent("ravi"), agent("kiran")]))).toEqual(["M1-T02→kiran"]);
  });

  it("respects the machine, the project's parallel limit and each account", () => {
    const tasks = [task("M1-T01"), task("M1-T02"), task("M1-T03")];
    const team = [agent("a1"), agent("a2"), agent("a3")];
    expect(
      pairs(input(tasks, team, { limits: { machineFree: 1, projectMaxParallel: 3 } })),
    ).toHaveLength(1);
    const oneWorking = [task("M1-T09", { status: "in_progress", assignee: "a9" }), ...tasks];
    expect(
      pairs(input(oneWorking, team, { limits: { machineFree: 9, projectMaxParallel: 2 } })),
    ).toHaveLength(1);
    const shared = team.map((a) => ({ ...a, accountId: "acct_1" }));
    expect(
      pairs(
        input(tasks, shared, {
          limits: { machineFree: 9, projectMaxParallel: 3, accountFree: { acct_1: 2 } },
        }),
      ),
    ).toHaveLength(2);
  });
});

describe("scheduler tick edge cases (review of P2-05)", () => {
  it("a blocked task still holds its paths", () => {
    const tasks = [
      task("M1-T01", { status: "blocked", assignee: "asha", files: ["src/a.ts"] }),
      task("M1-T02", { files: ["src/a.ts"] }),
    ];
    expect(pairs(input(tasks, [agent("ravi")]))).toEqual([]);
  });

  it("falls back to another agent when the warm one is busy", () => {
    const tasks = [
      task("M1-T01", { status: "done", assignee: "kiran" }),
      task("M1-T05", { status: "in_progress", assignee: "kiran" }),
      task("M1-T02", { needs: ["M1-T01"] }),
    ];
    expect(pairs(input(tasks, [agent("kiran"), agent("ravi")]))).toEqual(["M1-T02→ravi"]);
  });

  it("never treats an unknown need as done; an unknown milestone sorts last", () => {
    expect(pairs(input([task("M1-T01", { needs: ["M9-T01"] })], [agent("ravi")]))).toEqual([]);
    const tasks = [task("M7-T01", { milestoneId: "M7" }), task("M2-T01")];
    // M1 is reviewed, so M2 is the current milestone (ADR 0040).
    const reviewed = {
      ...milestones,
      M1: { ...milestones.M1, status: "completed" },
    } as typeof milestones;
    const one = { limits: { machineFree: 10, projectMaxParallel: 1 }, milestones: reviewed };
    expect(pairs(input(tasks, [agent("ravi")], one))).toEqual(["M2-T01→ravi"]);
  });

  it("holds a later milestone's tasks until every earlier milestone is reviewed (ADR 0040)", () => {
    const tasks = [task("M2-T01")];
    expect(pairs(input(tasks, [agent("ravi")]))).toEqual([]);
    const reviewed = {
      ...milestones,
      M1: { ...milestones.M1, status: "completed" },
    } as typeof milestones;
    expect(pairs(input(tasks, [agent("ravi")], { milestones: reviewed }))).toEqual(["M2-T01→ravi"]);
  });

  it("an account with no known limit does not stop its agents", () => {
    const team = [agent("a1", { accountId: "acct_9" })];
    const limits = { machineFree: 9, projectMaxParallel: 3, accountFree: { acct_1: 0 } };
    expect(pairs(input([task("M1-T01")], team, { limits }))).toEqual(["M1-T01→a1"]);
  });
});

describe("branch names (§1.11)", () => {
  it("are <agent>/<task-id>-<slug>, valid for the task.assigned schema", () => {
    expect(branchSlug("Add Cart Page — with qty!")).toBe("add-cart-page-with-qty");
    expect(branchFor("meera", { id: "M2-T07" as never, title: "!!!" })).toBe("meera/M2-T07");
    expect(branchSlug("x".repeat(80))).toHaveLength(40);
  });
});
