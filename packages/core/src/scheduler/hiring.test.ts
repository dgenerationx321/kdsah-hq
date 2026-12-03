import { describe, expect, it } from "vitest";
import type { AgentRow, ApprovedTeamRow, MilestoneRow, TaskRow } from "@kdsah-hq/shared";
import { reconcileTeam } from "./hiring.js";

/** P2-09: hiring and retiring to match the approved team (§1.9; ADR 0037). */

const agent = (id: string, role: string, over: Partial<AgentRow> = {}): AgentRow =>
  ({
    id,
    name: `${id.charAt(0).toUpperCase()}${id.slice(1)}`,
    role,
    cli: "claude-code",
    sandboxMode: "lite",
    status: "idle",
    tokenHash: "0".repeat(64),
    createdAt: "2026-12-03T10:00:00.000Z",
    ...over,
  }) as AgentRow;

const team = (agents: Record<string, unknown>[]): ApprovedTeamRow => ({
  proposalId: "hq_prop_1",
  approvedAt: "2026-12-03T10:00:00.000Z",
  agents: agents.map((a) => ({
    count: 1,
    cli: "claude",
    why: "Does the work well",
    ...a,
  })) as never,
});

const milestone = (id: string, position: number, status: MilestoneRow["status"] = "open") =>
  ({ id, title: id, position, acceptance: ["x"], status }) as MilestoneRow;

const base = { tasks: {}, milestones: {} };

describe("reconcileTeam", () => {
  it("hires the missing agents with the user's names first, then HQ's", () => {
    const plan = reconcileTeam({
      ...base,
      team: team([
        { role: "frontend-dev", count: 2, names: ["Asha", "Kabir"] },
        { role: "backend-dev", cli: "codex", modelTier: "medium" },
      ]),
      agents: { leela: agent("leela", "lead", { name: "Leela" }) },
    });
    expect(plan.hires).toEqual([
      { agentId: "asha", name: "Asha", role: "frontend-dev", cli: "claude-code" },
      { agentId: "kabir", name: "Kabir", role: "frontend-dev", cli: "claude-code" },
      { agentId: "meera", name: "Meera", role: "backend-dev", cli: "codex", modelTier: "medium" },
    ]);
    expect(plan.retire).toEqual([]);
  });

  it("never reuses a name or id, stopped agents included; counts agents already there", () => {
    const plan = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev", count: 2 }]),
      agents: {
        meera: agent("meera", "frontend-dev", { name: "Meera" }),
        ravi: agent("ravi", "backend-dev", { name: "Ravi", status: "stopped" }),
      },
    });
    expect(plan.hires.map((h) => h.agentId)).toEqual(["asha"]);
  });

  it("hires a joinAt line only once its milestone has started", () => {
    const security = team([
      { role: "frontend-dev" },
      { role: "security-engineer", type: "gate", joinAt: "M2" },
    ]);
    const agents = { meera: agent("meera", "frontend-dev") };
    const before = reconcileTeam({
      ...base,
      team: security,
      agents,
      milestones: { M1: milestone("M1", 0), M2: milestone("M2", 1) },
    });
    expect(before.hires).toEqual([]);
    const after = reconcileTeam({
      ...base,
      team: security,
      agents,
      milestones: { M1: milestone("M1", 0, "completed"), M2: milestone("M2", 1) },
    });
    expect(after.hires.map((h) => h.role)).toEqual(["security-engineer"]);
  });

  it("retires idle agents with no task beyond the count, newest first; busy ones stay", () => {
    const agents = {
      meera: agent("meera", "frontend-dev", { createdAt: "2026-12-01T00:00:00.000Z" }),
      asha: agent("asha", "frontend-dev", { createdAt: "2026-12-02T00:00:00.000Z" }),
      kabir: agent("kabir", "frontend-dev", { createdAt: "2026-12-03T00:00:00.000Z" }),
      ravi: agent("ravi", "backend-dev"),
      leela: agent("leela", "lead"),
    };
    const tasks = {
      "M1-T01": { id: "M1-T01", status: "in_progress", assignee: "kabir" } as TaskRow,
    };
    const plan = reconcileTeam({
      ...base,
      tasks,
      team: team([{ role: "frontend-dev", count: 1 }]),
      agents,
    });
    // Two frontend devs too many: kabir is busy, so asha (newest idle) and meera go; ravi's role was
    // dropped; the lead is never retired.
    expect(plan.retire.sort()).toEqual(["asha", "meera", "ravi"]);
  });

  it("gives each hire the least-loaded account of its CLI; flags roles it cannot hire", () => {
    const plan = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev", count: 2 }, { role: "data-engineer" }]),
      agents: { leela: agent("leela", "lead", { accountId: "acc_a" }) },
      accounts: [
        { id: "acc_a", cli: "claude-code" },
        { id: "acc_b", cli: "claude-code" },
        { id: "acc_c", cli: "codex" },
      ],
    });
    expect(plan.hires.map((h) => h.accountId)).toEqual(["acc_b", "acc_a"]);
    expect(plan.unsupported).toEqual(["data-engineer"]);
  });

  it("does nothing before a team is approved", () => {
    expect(reconcileTeam({ ...base, team: undefined, agents: {} })).toEqual({
      hires: [],
      retire: [],
      unsupported: [],
    });
  });
});
