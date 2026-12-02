import { describe, expect, it } from "vitest";
import type { TaskRow, TasksState } from "@kdsah-hq/shared";
import { locksHeldByOthers } from "./locks.js";

const task = (id: string, over: Partial<TaskRow>): TaskRow =>
  ({
    id,
    milestoneId: "M1",
    title: id,
    body: "",
    role: "backend-dev",
    files: [],
    needs: [],
    shared: [],
    size: "S",
    acceptance: [],
    status: "todo",
    rounds: 0,
    createdAt: "2026-12-02T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
    ...over,
  }) as TaskRow;

describe("locks held by other agents' tasks (ADR 0023)", () => {
  it("are the files and shared patterns of others' tasks from assignment until merge or abandon", () => {
    const tasks: TasksState = {
      "M1-T01": task("M1-T01", {
        assignee: "meera" as never,
        status: "in_progress",
        files: ["src/hello.txt"],
      }),
      "M1-T02": task("M1-T02", {
        assignee: "ravi" as never,
        status: "assigned",
        files: ["src/api/**"],
        shared: ["package.json"],
      }),
      "M1-T03": task("M1-T03", { assignee: "ravi" as never, status: "blocked", files: ["db/**"] }),
      "M1-T04": task("M1-T04", { assignee: "ravi" as never, status: "done", files: ["old/**"] }),
      "M1-T05": task("M1-T05", {
        assignee: "ravi" as never,
        status: "cancelled",
        files: ["gone/**"],
      }),
      "M1-T06": task("M1-T06", { status: "todo", files: ["later/**"] }),
    };
    expect(locksHeldByOthers(tasks, "meera").sort()).toEqual([
      "db/**",
      "package.json",
      "src/api/**",
    ]);
    expect(locksHeldByOthers(tasks, "ravi")).toEqual(["src/hello.txt"]);
  });

  it("go to whoever was assigned first: a later overlapping task waits, never a deadlock", () => {
    const tasks: TasksState = {
      "M1-T01": task("M1-T01", {
        assignee: "meera" as never,
        status: "in_progress",
        files: ["src/**"],
        shared: ["package.json"],
      }),
      "M1-T02": task("M1-T02", {
        assignee: "ravi" as never,
        status: "assigned",
        files: ["src/api/**"],
        shared: ["package.json"],
      }),
    };
    const order = new Map([
      ["M1-T01", 10],
      ["M1-T02", 20],
    ]);
    // meera took her locks first: ravi's later task holds nothing against her.
    expect(locksHeldByOthers(tasks, "meera", order)).toEqual([]);
    // ravi waits for everything meera holds, including the shared file.
    expect(locksHeldByOthers(tasks, "ravi", order).sort()).toEqual(["package.json", "src/**"]);
    // An agent without a task of its own is held off every locked pattern.
    expect(locksHeldByOthers(tasks, "leela", order).sort()).toEqual([
      "package.json",
      "src/**",
      "src/api/**",
    ]);
  });
});
