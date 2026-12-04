import { describe, expect, it } from "vitest";
import { UI_PROJECTIONS } from "@kdsah-hq/core";
import type { TaskRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";
import { boardColumns, layoutGraph, lockEdges, NODE_W } from "./model.js";

/** The Plan screen's pure reads (P3-06 part B). */

const empty = (): ProjectState =>
  Object.fromEntries(
    Object.entries(UI_PROJECTIONS).map(([name, r]) => [name, r.initial]),
  ) as ProjectState;

const task = (id: string, status: TaskRow["status"], needs: string[] = []): TaskRow =>
  ({
    id,
    milestoneId: id.slice(0, 2),
    title: id,
    body: id,
    role: "frontend-dev",
    files: [],
    needs,
    shared: [],
    size: "S",
    acceptance: [],
    status,
    rounds: 0,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
  }) as unknown as TaskRow;

describe("the board", () => {
  it("shows the flow columns always and blocked / cancelled / reverted only when used, in plan order", () => {
    const state: ProjectState = {
      ...empty(),
      tasks: {
        "M1-T10": task("M1-T10", "todo"),
        "M1-T2": task("M1-T2", "todo"),
        "M1-T03": task("M1-T03", "blocked"),
      },
    };
    const columns = boardColumns(state);
    expect(columns.map((c) => c.status)).toEqual([
      "todo",
      "assigned",
      "in_progress",
      "checks",
      "gates",
      "ready_to_merge",
      "done",
      "blocked",
    ]);
    expect(columns[0]?.tasks.map((t) => t.id)).toEqual(["M1-T2", "M1-T10"]);
  });
});

describe("the graph layout", () => {
  it("puts milestones in columns and tasks by the depth of their needs inside each", () => {
    const { nodes, columns } = layoutGraph(
      [
        { id: "M1-T01", milestoneId: "M1", needs: [] },
        { id: "M1-T02", milestoneId: "M1", needs: ["M1-T01"] },
        { id: "M1-T03", milestoneId: "M1", needs: [] },
        // A need on another milestone does not move a task inside its own column.
        { id: "M2-T01", milestoneId: "M2", needs: ["M1-T02"] },
      ],
      ["M1", "M2"],
    );
    const at = Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y]]));
    expect(at["M1-T01"]).toEqual([0, 0]);
    expect(at["M1-T03"]?.[0]).toBe(0);
    expect(at["M1-T02"]?.[0]).toBeGreaterThan(NODE_W);
    expect(columns.map((c) => c.milestoneId)).toEqual(["M1", "M2"]);
    expect(at["M2-T01"]?.[0]).toBe(columns[1]?.x);
    expect(at["M2-T01"]?.[1]).toBe(0);
  });

  it("survives a cycle (validation refuses one, but a view must not hang)", () => {
    const { nodes } = layoutGraph(
      [
        { id: "M1-T01", milestoneId: "M1", needs: ["M1-T02"] },
        { id: "M1-T02", milestoneId: "M1", needs: ["M1-T01"] },
      ],
      ["M1"],
    );
    expect(nodes).toHaveLength(2);
  });

  it("draws a lock edge from each holder to the task it keeps waiting", () => {
    expect(
      lockEdges({
        "M1-T02": { kind: "locked", by: ["M1-T01", "M1-T05"] as TaskRow["needs"] },
        "M1-T03": { kind: "ready" },
      }),
    ).toEqual([
      { from: "M1-T01", to: "M1-T02" },
      { from: "M1-T05", to: "M1-T02" },
    ]);
  });
});
