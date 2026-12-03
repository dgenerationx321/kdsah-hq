import { describe, expect, it } from "vitest";
import type { AgentRow, TaskRow } from "@kdsah-hq/shared";
import { orphanedTasks } from "./orphans.js";

/** ADR 0044: work that comes back to an agent the user stopped returns to todo. */

const agent = (id: string, status: AgentRow["status"]): AgentRow =>
  ({ id, name: id, role: "frontend-dev", status }) as AgentRow;
const task = (id: string, status: TaskRow["status"], assignee?: string): TaskRow =>
  ({ id, status, ...(assignee === undefined ? {} : { assignee }) }) as TaskRow;

describe("orphanedTasks", () => {
  it("finds assigned and in-progress tasks of stopped or missing agents only", () => {
    const agents = { meera: agent("meera", "stopped"), ravi: agent("ravi", "idle") };
    const tasks = {
      a: task("a", "in_progress", "meera"),
      b: task("b", "assigned", "ghost"),
      c: task("c", "in_progress", "ravi"),
      d: task("d", "checks", "meera"),
      e: task("e", "todo"),
    };
    expect(orphanedTasks(tasks, agents).map((t) => t.id)).toEqual(["a", "b"]);
  });
});
