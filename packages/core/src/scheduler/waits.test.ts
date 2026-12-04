import { describe, expect, it } from "vitest";
import type {
  AgentRow,
  MilestoneRow,
  MilestonesState,
  TaskRow,
  TasksState,
} from "@kdsah-hq/shared";
import { tick } from "./tick.js";
import { lockHolders, waitReasons } from "./waits.js";

/** Why a waiting task waits (ADR 0052), by the scheduler's own rules. */

type TaskOver = Omit<Partial<TaskRow>, "needs"> & { needs?: string[] };

const task = (id: string, over: TaskOver = {}): TaskRow =>
  ({
    id,
    milestoneId: id.slice(0, 2),
    title: id,
    body: id,
    role: "frontend-dev",
    files: [`src/${id}/**`],
    needs: [],
    shared: [],
    size: "S",
    acceptance: ["done"],
    status: "todo",
    rounds: 0,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
    ...over,
  }) as TaskRow;

const milestone = (id: string, position: number, status: "open" | "completed" = "open") =>
  ({ id, title: id, position, acceptance: [], status }) as unknown as MilestoneRow;

const tasksOf = (...rows: TaskRow[]): TasksState => Object.fromEntries(rows.map((t) => [t.id, t]));
const milestones: MilestonesState = { M1: milestone("M1", 0), M2: milestone("M2", 1) };

describe("waitReasons", () => {
  it("gives each todo task the first reason the scheduler would stop at", () => {
    const tasks = tasksOf(
      task("M1-T01", { status: "in_progress", shared: ["package.json"] }),
      task("M1-T02", { needs: ["M1-T01"] }),
      task("M1-T03", { shared: ["package.json"] }),
      task("M1-T04"),
      task("M1-T05", { revertPr: 9 }),
      task("M1-T06"),
      task("M2-T01"),
      task("M1-T07", { status: "done" }),
    );
    expect(waitReasons({ tasks, milestones, held: new Set(["M1-T06"]) })).toEqual({
      "M1-T02": { kind: "needs", tasks: ["M1-T01"] },
      "M1-T03": { kind: "locked", by: ["M1-T01"] },
      "M1-T04": { kind: "ready" },
      "M1-T05": { kind: "revert", prNumber: 9 },
      "M1-T06": { kind: "held" },
      "M2-T01": { kind: "milestone", milestoneId: "M1" },
    });
  });

  it("lets a later milestone's task run once the earlier one is completed", () => {
    const done = { M1: milestone("M1", 0, "completed"), M2: milestone("M2", 1) };
    expect(
      waitReasons({ tasks: tasksOf(task("M2-T01")), milestones: done, held: new Set() }),
    ).toEqual({ "M2-T01": { kind: "ready" } });
  });

  it("only counts holders in a state that holds paths, with overlapping globs", () => {
    const tasks = tasksOf(
      task("M1-T01", { status: "done", files: ["src/**"] }),
      task("M1-T02", { status: "blocked", files: ["src/cart/**"] }),
      task("M1-T03", { files: ["src/cart/total.ts"] }),
    );
    const t3 = tasks["M1-T03"];
    if (t3 === undefined) throw new Error("task");
    expect(lockHolders(tasks, t3)).toEqual(["M1-T02"]);
  });

  it("covers the edges: unknown milestone, unknown need, held before revert, shared vs files", () => {
    const tasks = tasksOf(
      task("M9-T01"),
      task("M1-T01", { needs: ["M1-T99"] }),
      task("M1-T02", { revertPr: 3 }),
      task("M1-T03", { status: "gates", files: ["src/cart/**"] }),
      task("M1-T04", { files: ["src/m1-t04/**"], shared: ["src/cart/index.ts"] }),
    );
    expect(waitReasons({ tasks, milestones, held: new Set(["M1-T02"]) })).toEqual({
      // A milestone HQ does not know does not hold a task (as in tick).
      "M9-T01": { kind: "ready" },
      // A need on a task HQ does not know counts as not done.
      "M1-T01": { kind: "needs", tasks: ["M1-T99"] },
      "M1-T02": { kind: "held" },
      "M1-T04": { kind: "locked", by: ["M1-T03"] },
    });
  });

  it("agrees with tick: every task tick assigns is ready, and no other is assigned", () => {
    const tasks = tasksOf(
      task("M1-T01", {
        status: "in_progress",
        shared: ["package.json"],
        assignee: "meera" as never,
      }),
      task("M1-T02", { needs: ["M1-T01"] }),
      task("M1-T03", { shared: ["package.json"] }),
      task("M1-T04"),
      task("M1-T05", { revertPr: 9 }),
      task("M1-T06"),
      task("M2-T01"),
    );
    const agent = (id: string): AgentRow =>
      ({
        id,
        name: id,
        role: "frontend-dev",
        status: "idle",
        createdAt: "2026-12-04T09:00:00.000Z",
      }) as unknown as AgentRow;
    const agents = { ravi: agent("ravi"), asha: agent("asha"), kabir: agent("kabir") };
    const held = new Set(["M1-T06"]);
    const assigned = tick({
      paused: false,
      tasks,
      agents,
      milestones,
      priorities: {},
      limits: { machineFree: 10, projectMaxParallel: 10 },
      held,
    }).map((a) => a.taskId);
    const reasons = waitReasons({ tasks, milestones, held });
    const ready = Object.keys(reasons).filter((id) => reasons[id]?.kind === "ready");
    expect(assigned.sort()).toEqual(ready.sort());
  });
});
