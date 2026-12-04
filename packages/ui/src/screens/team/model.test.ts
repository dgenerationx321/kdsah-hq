import { describe, expect, it } from "vitest";
import { UI_PROJECTIONS } from "@kdsah-hq/core";
import type { AgentView, TaskRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";
import { currentTask, teamByRole, toHire } from "./model.js";

/** The Team screen's pure reads (P3-07). */

const empty = (): ProjectState =>
  Object.fromEntries(
    Object.entries(UI_PROJECTIONS).map(([name, r]) => [name, r.initial]),
  ) as ProjectState;

const agent = (id: string, role: string, at: string, over: Partial<AgentView> = {}): AgentView =>
  ({
    id,
    name: id,
    role,
    cli: "claude-code",
    sandboxMode: "lite",
    status: "idle",
    createdAt: at,
    ...over,
  }) as unknown as AgentView;

describe("the team", () => {
  const state: ProjectState = {
    ...empty(),
    agents: {
      ravi: agent("ravi", "qa", "2026-12-04T10:00:03Z"),
      meera: agent("meera", "frontend-dev", "2026-12-04T10:00:02Z"),
      asha: agent("asha", "lead", "2026-12-04T10:00:01Z"),
      diya: agent("diya", "frontend-dev", "2026-12-04T10:00:01Z"),
      old: agent("old", "backend-dev", "2026-12-04T09:00:00Z", { status: "stopped" }),
    } as unknown as ProjectState["agents"],
  };

  it("groups by role: lead, builders, gates; hiring order inside; stopped agents left out", () => {
    expect(teamByRole(state).map((g) => [g.role, g.agents.map((a) => a.id)])).toEqual([
      ["lead", ["asha"]],
      ["frontend-dev", ["diya", "meera"]],
      ["qa", ["ravi"]],
    ]);
  });

  it("lists the approved roles still to hire", () => {
    const approved: ProjectState = {
      ...state,
      approvedTeam: {
        current: {
          proposalId: "p1",
          approvedAt: "2026-12-04T09:00:00Z",
          agents: [
            { role: "frontend-dev", count: 2, cli: "claude", why: "Pages and components" },
            { role: "backend-dev", count: 1, cli: "codex", why: "The orders API work" },
          ],
        },
      } as unknown as ProjectState["approvedTeam"],
    };
    expect(toHire(approved)).toEqual([{ role: "backend-dev", missing: 1 }]);
    expect(toHire(state)).toEqual([]);
  });

  it("finds the task an agent holds now", () => {
    const task = (id: string, status: TaskRow["status"]) =>
      ({ id, assignee: "meera", status }) as unknown as TaskRow;
    const withTasks: ProjectState = {
      ...state,
      tasks: {
        a: task("M1-T01", "done"),
        b: task("M1-T02", "in_progress"),
      },
    };
    expect(currentTask(withTasks, "meera")?.id).toBe("M1-T02");
    expect(currentTask(withTasks, "ravi")).toBeUndefined();
  });
});
