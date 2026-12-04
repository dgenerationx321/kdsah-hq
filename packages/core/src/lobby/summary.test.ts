import { describe, expect, it } from "vitest";
import type {
  ActionsState,
  AgentsState,
  CostsState,
  MilestonesState,
  TasksState,
} from "@kdsah-hq/shared";
import { lobbySummary, runningAgents } from "./summary.js";

/** ADR 0049: one rule for the daemon's project list and the browser's Lobby and HUD. */

const agents = {
  "dev-1": { id: "dev-1", status: "working" },
  "dev-2": { id: "dev-2", status: "idle" },
  "qa-1": { id: "qa-1", status: "idle" },
  "dev-3": { id: "dev-3", status: "stopped" },
} as unknown as AgentsState;

const tasks = {
  "M1-T1": { id: "M1-T1", status: "in_progress", assignee: "dev-1" },
  // An idle agent holding an assigned task keeps its slot.
  "M1-T2": { id: "M1-T2", status: "assigned", assignee: "dev-2" },
  "M1-T3": { id: "M1-T3", status: "done", assignee: "qa-1" },
} as unknown as TasksState;

describe("lobby summary", () => {
  it("counts running agents by state and by the tasks they hold", () => {
    expect([...runningAgents(agents, tasks)].sort()).toEqual(["dev-1", "dev-2"]);
  });

  it("reads needs-you, today's cost (UTC day) and milestones", () => {
    const summary = lobbySummary(
      {
        agents,
        tasks,
        actions: {
          a1: { status: "open" },
          a2: { status: "resolved" },
          a3: { status: "open" },
        } as unknown as ActionsState,
        costs: {
          "day:2026-12-04": { apiUsd: 4.2 },
          "day:2026-12-03": { apiUsd: 9 },
        } as unknown as CostsState,
        milestones: {
          M1: { status: "completed" },
          M2: { status: "active" },
        } as unknown as MilestonesState,
      },
      // 23:30 in India is still 18:00 UTC on the 4th.
      new Date("2026-12-04T18:00:00.000Z"),
    );
    expect(summary).toEqual({
      agentsWorking: 2,
      agentsTotal: 3,
      needsYou: 2,
      costTodayUsd: 4.2,
      milestones: { completed: 1, total: 2 },
    });
  });

  it("is zero for a new project", () => {
    expect(
      lobbySummary({ agents: {}, tasks: {}, actions: {}, costs: {}, milestones: {} }, new Date()),
    ).toEqual({
      agentsWorking: 0,
      agentsTotal: 0,
      needsYou: 0,
      costTodayUsd: 0,
      milestones: { completed: 0, total: 0 },
    });
  });
});
