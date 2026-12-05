import { HqError, TaskStatusSchema, type TaskStatus } from "@kdsah-hq/shared";
import { describe, expect, it } from "vitest";
import { tasksProjection, type TaskRow, type TasksState } from "./tasks.js";
import { stored } from "./test-helpers.js";

/**
 * §2.1 task moves through `task.status`, written out independently of the implementation
 * (plus `ready_to_merge → in_progress` from ADR 0003). `blocked` → origin is tested separately.
 */
const SPEC_MOVES: Record<TaskStatus, TaskStatus[]> = {
  todo: ["blocked", "cancelled"],
  assigned: ["in_progress", "todo", "blocked", "cancelled"],
  in_progress: ["checks", "todo", "blocked", "cancelled"],
  checks: ["in_progress", "gates", "blocked", "cancelled"],
  gates: ["in_progress", "ready_to_merge", "blocked", "cancelled"],
  ready_to_merge: ["done", "in_progress", "blocked", "cancelled"],
  done: [],
  reverted: ["todo"],
  blocked: ["cancelled"],
  cancelled: [],
};

const STATUSES = TaskStatusSchema.options;

const task = (status: TaskStatus, extra: Partial<TaskRow> = {}): TasksState => ({
  "M1-T01": {
    id: "M1-T01" as TaskRow["id"],
    milestoneId: "M1" as TaskRow["milestoneId"],
    title: "Add greeting file",
    body: "Add src/hello.txt so the skeleton has one tracked file.",
    role: "frontend-dev",
    files: ["src/hello.txt"],
    needs: [],
    shared: [],
    size: "S",
    acceptance: ["File exists with greeting"],
    status,
    rounds: 0,
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-11-30T10:00:00.000Z",
    ...extra,
  },
});

const move = (state: TasksState, from: TaskStatus, to: TaskStatus): TasksState =>
  tasksProjection.apply(state, stored("task.status", { from, to }));

const row = (state: TasksState): TaskRow => {
  const r = state["M1-T01"];
  if (r === undefined) throw new Error("task missing");
  return r;
};

describe("task.status transition table (exhaustive)", () => {
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      const allowed = SPEC_MOVES[from].includes(to);
      it(`${from} → ${to} is ${allowed ? "allowed" : "rejected"}`, () => {
        const state = task(from, from === "blocked" ? { blockedFrom: "gates" } : {});
        if (allowed) expect(row(move(state, from, to)).status).toBe(to);
        else if (!(from === "blocked" && to === "gates")) {
          expect(() => move(state, from, to)).toThrow(HqError);
        }
      });
    }
  }
});

describe("task lifecycle", () => {
  it("creates a task in todo and rejects a duplicate", () => {
    const state = tasksProjection.apply({}, stored("task.created"));
    expect(row(state)).toMatchObject({ status: "todo", rounds: 0, size: "S" });
    expect(() => tasksProjection.apply(state, stored("task.created"))).toThrow(/already exists/);
  });

  it("assigns only a todo task, recording assignee and branch", () => {
    const state = tasksProjection.apply(task("todo"), stored("task.assigned"));
    expect(row(state)).toMatchObject({
      status: "assigned",
      assignee: "meera",
      branch: "meera/M1-T01-add-greeting",
    });
    expect(() => tasksProjection.apply(state, stored("task.assigned"))).toThrow(
      /only a todo task can be assigned/,
    );
  });

  it("rejects todo → assigned through task.status (assignment has its own event)", () => {
    expect(() => move(task("todo"), "todo", "assigned")).toThrow(HqError);
  });

  it("returns a blocked task only to the state it came from", () => {
    const blocked = move(task("gates"), "gates", "blocked");
    expect(row(blocked)).toMatchObject({ status: "blocked", blockedFrom: "gates" });
    expect(() => move(blocked, "blocked", "checks")).toThrow(HqError);
    const back = move(blocked, "blocked", "gates");
    expect(row(back).status).toBe("gates");
    expect(row(back)).not.toHaveProperty("blockedFrom");
  });

  it("sends a task back to todo when its agent is lost, keeping the branch", () => {
    const state = task("in_progress", {
      assignee: "meera" as TaskRow["assignee"] & string,
      branch: "meera/M1-T01",
    });
    const after = row(move(state, "in_progress", "todo"));
    expect(after.status).toBe("todo");
    expect(after.branch).toBe("meera/M1-T01");
    expect(after).not.toHaveProperty("assignee");
  });

  it("rejects an out-of-date status change", () => {
    expect(() => move(task("checks"), "in_progress", "checks")).toThrow(/out of date/);
  });

  it("rejects moving a task that does not exist", () => {
    expect(() => move({}, "todo", "blocked")).toThrow(/does not exist/);
  });

  it("reverts only a done task", () => {
    expect(row(tasksProjection.apply(task("done"), stored("task.reverted"))).status).toBe(
      "reverted",
    );
    expect(() => tasksProjection.apply(task("gates"), stored("task.reverted"))).toThrow(
      /only a done task can be reverted/,
    );
  });

  it("links the PR and counts failed gate rounds for it", () => {
    let state = tasksProjection.apply(task("in_progress"), stored("pr.opened"));
    expect(row(state).prNumber).toBe(1);
    state = tasksProjection.apply(state, stored("gate.failed"));
    state = tasksProjection.apply(state, stored("gate.failed", { round: 2 }));
    state = tasksProjection.apply(state, stored("gate.failed", { prNumber: 99 }));
    expect(row(state).rounds).toBe(2);
  });

  it("ignores events it does not own", () => {
    const state = task("todo");
    expect(tasksProjection.apply(state, stored("project.paused"))).toBe(state);
  });
});

describe("the setup test run task (OQ-32, ADR 0067)", () => {
  it("is the lead's only task: a lead task without that origin is refused", () => {
    expect(() => tasksProjection.apply({}, stored("task.created", { role: "lead" }))).toThrow();
    const state = tasksProjection.apply(
      {},
      stored("task.created", {
        taskId: "M0-T01",
        milestoneId: "M0",
        role: "lead",
        origin: "setup-test-run",
      }),
    );
    expect(state["M0-T01"]).toMatchObject({
      role: "lead",
      origin: "setup-test-run",
      status: "todo",
    });
  });
});
