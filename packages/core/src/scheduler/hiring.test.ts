import { describe, expect, it } from "vitest";
import type { AgentRow, ApprovedTeamRow, MilestoneRow, TaskRow } from "@kdsah-hq/shared";
import { AGENT_NAMES, LEAD_NAME, namesFor, reconcileTeam } from "./hiring.js";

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

  it("keeps the slot of an agent the user stopped empty until the next approved team (ADR 0044)", () => {
    const stopped = (at: string) =>
      agent("meera", "frontend-dev", { status: "stopped", reason: "user", stoppedAt: at });
    const after = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev" }]),
      agents: { meera: stopped("2026-12-03T11:00:00.000Z") },
    });
    expect(after.hires).toEqual([]);
    // Stopped before this team was approved: the approval asked for the agent again.
    const before = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev" }]),
      agents: { meera: stopped("2026-12-03T09:00:00.000Z") },
    });
    expect(before.hires.map((h) => h.role)).toEqual(["frontend-dev"]);
    // Retired by a team change (not the user): the slot is filled as usual.
    const retired = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev" }]),
      agents: {
        meera: agent("meera", "frontend-dev", {
          status: "stopped",
          reason: "retired",
          stoppedAt: "2026-12-03T11:00:00.000Z",
        }),
      },
    });
    expect(retired.hires.map((h) => h.role)).toEqual(["frontend-dev"]);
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
      restart: [],
    });
  });

  it("keeps any name but never gives an invalid or reserved id", () => {
    const plan = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev", count: 3, names: ["Lead", "मीरा", "Renée"] }]),
      agents: {},
    });
    expect(plan.hires.map((h) => [h.name, h.agentId])).toEqual([
      ["Lead", "agent-1"],
      ["मीरा", "agent-2"],
      ["Renée", "renee"],
    ]);
  });

  it("restarts a team agent whose start failed, or retires it first when over the count", () => {
    const lost = agent("asha", "frontend-dev", { status: "offline", reason: "session_lost" });
    const kept = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev", count: 1 }]),
      agents: { asha: lost },
    });
    expect(kept).toMatchObject({ hires: [], retire: [], restart: ["asha"] });
    const over = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev", count: 1 }]),
      agents: { asha: lost, meera: agent("meera", "frontend-dev") },
    });
    expect(over).toMatchObject({ retire: ["asha"], restart: [] });
  });

  it("never retires a gate agent holding a running review", () => {
    const plan = reconcileTeam({
      ...base,
      team: team([{ role: "frontend-dev" }]),
      agents: { meera: agent("meera", "frontend-dev"), quinn: agent("quinn", "qa") },
      gateRuns: {
        run_1: {
          runId: "run_1",
          prNumber: 1,
          gate: "qa",
          round: 1,
          agentId: "quinn",
          status: "running",
        } as never,
      },
    });
    expect(plan.retire).toEqual([]);
  });

  it("does not start a joinAt milestone while an earlier one is not approved yet", () => {
    const plan = reconcileTeam({
      ...base,
      team: team([{ role: "security-engineer", type: "gate", joinAt: "M3" }]),
      agents: {},
      // M2 (position 1) is still a draft: M3 has not started even though M1 is done.
      milestones: { M1: milestone("M1", 0, "completed"), M3: milestone("M3", 2) },
    });
    expect(plan.hires).toEqual([]);
  });

  it("hires the lead once the project has an input, on the first account's CLI (ADR 0039)", () => {
    const plan = reconcileTeam({
      ...base,
      team: undefined,
      agents: {},
      leadWanted: true,
      accounts: [{ id: "acc_o", cli: "codex" }],
    });
    expect(plan.hires).toEqual([
      { agentId: "deepak", name: "Deepak", role: "lead", cli: "codex", accountId: "acc_o" },
    ]);
    // Never a second lead, and a lead whose start failed is started again.
    const again = reconcileTeam({
      ...base,
      team: undefined,
      agents: { leela: agent("leela", "lead", { status: "offline", reason: "session_lost" }) },
      leadWanted: true,
    });
    expect(again).toMatchObject({ hires: [], restart: ["leela"] });
  });
});

describe("agent names (ADR 0071)", () => {
  it("the lead is always Deepak", () => {
    expect(LEAD_NAME).toBe("Deepak");
    expect(AGENT_NAMES).not.toContain(LEAD_NAME);
  });

  it("each project gives HQ's names in its own order, the same on every pass", () => {
    const a = namesFor("shop-7f3a2c");
    expect(namesFor("shop-7f3a2c")).toEqual(a);
    expect([...a].sort()).toEqual([...AGENT_NAMES].sort());
    expect(namesFor("blog-1b2c3d")).not.toEqual(a);
    expect(namesFor(undefined)).toEqual(AGENT_NAMES);
    // Across many projects the first hire is not always the same name.
    const firsts = new Set(Array.from({ length: 40 }, (_, i) => namesFor(`p-${String(i)}`)[0]));
    expect(firsts.size).toBeGreaterThan(10);
  });

  it("a team hired with a seed takes the first free names in the project's order", () => {
    const order = namesFor("shop-7f3a2c");
    const plan = reconcileTeam({
      ...base,
      team: team([{ role: "backend-dev", count: 3 }]),
      nameSeed: "shop-7f3a2c",
      leadWanted: true,
      agents: {},
    });
    const names = plan.hires.map((h) => h.name);
    expect(names).toHaveLength(4);
    expect(names[0]).toBe("Deepak");
    expect(names.slice(1)).toEqual(order.slice(0, names.length - 1));
  });

  it("skips names already taken in the project, in the project's order", () => {
    const order = namesFor("shop-7f3a2c");
    const taken = order[0] ?? "";
    const plan = reconcileTeam({
      ...base,
      team: team([{ role: "backend-dev", count: 2 }]),
      nameSeed: "shop-7f3a2c",
      agents: {
        deepak: agent("deepak", "lead", { name: "Deepak" }),
        x: agent("x", "backend-dev", { name: taken }),
      },
    });
    expect(plan.hires.map((h) => h.name)).toEqual([order[1]]);
  });
});
