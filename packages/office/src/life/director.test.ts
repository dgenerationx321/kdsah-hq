import { describe, expect, it } from "vitest";
import type { AgentId, AgentStatus, TaskId, TaskStatus } from "@kdsah-hq/shared";
import { cuesBetween, sceneOf, type LifeInput } from "./director.js";

/** The office's director (§1.15, §2.1; ADR 0060). */

type Agents = LifeInput["agents"];

const agent = (id: string, role: string, status: AgentStatus, over: object = {}) =>
  ({
    id,
    role,
    status,
    createdAt: `2026-12-05T10:00:0${String(id.length)}Z`,
    ...over,
  }) as Agents[string];

const base = (over: Partial<LifeInput> = {}): LifeInput => ({
  agents: {
    lead: agent("lead", "lead", "working"),
    meera: agent("meera", "frontend-dev", "working"),
  },
  tasks: {},
  pullRequests: {},
  gateRuns: {},
  actions: {},
  milestones: {},
  spec: undefined,
  budgetHot: false,
  ...over,
});

const task = (id: string, status: TaskStatus, assignee?: string, prNumber?: number) =>
  ({ id, status, assignee, prNumber }) as LifeInput["tasks"][string];

const run = (prNumber: number, gate: string, status: string, round = 1, startedAt = "t1") =>
  ({ prNumber, gate, status, round, startedAt }) as LifeInput["gateRuns"][string];

describe("sceneOf: the §2.1 looks", () => {
  it.each<[AgentStatus, object]>([
    ["provisioning", { place: "desk", pose: "stand" }],
    ["signing_in", { place: "desk", pose: "stand", bubble: "key" }],
    ["idle", { place: "desk", pose: "idle" }],
    ["working", { place: "desk", pose: "typing" }],
    ["needs_input", { place: "desk", pose: "typing", bubble: "alert" }],
    [
      "paused",
      { place: "lounge", pose: "stand", bubble: "clock", resetAt: "2026-12-05T11:00:00Z" },
    ],
    ["stuck", { place: "pace", pose: "stand" }],
    ["offline", { place: "away", pose: "stand" }],
  ])("%s", (status, look) => {
    const scene = sceneOf(
      base({
        agents: {
          a: agent("a", "backend-dev", status, { resetAt: "2026-12-05T11:00:00Z" }),
        },
      }),
    );
    expect(scene.agents[0]).toEqual({ id: "a", ...look });
  });

  it("leaves stopped agents out and keeps hiring order", () => {
    const scene = sceneOf(
      base({
        agents: {
          zz: agent("zz", "qa", "working", { createdAt: "2026-12-05T09:00:00Z" }),
          gone: agent("gone", "pm", "stopped"),
          aa: agent("aa", "reviewer", "idle", { createdAt: "2026-12-05T11:00:00Z" }),
        },
      }),
    );
    expect(scene.agents.map((a) => a.id)).toEqual(["zz", "aa"]);
  });

  it("an open Inbox item puts a red ! over its agent and the dot on the user's desk", () => {
    const scene = sceneOf(
      base({ actions: { x: { status: "open", agentId: "meera" as AgentId } } }),
    );
    expect(scene.agents.find((a) => a.id === "meera")?.bubble).toBe("alert");
    expect(scene.inboxDot).toBe(true);
    expect(
      sceneOf(base({ actions: { x: { status: "resolved", agentId: "meera" as AgentId } } }))
        .inboxDot,
    ).toBe(false);
  });

  it("ticks done milestones and turns the cost meter red near the budget", () => {
    const scene = sceneOf(
      base({
        budgetHot: true,
        milestones: { M1: { status: "completed" }, M2: { status: "open" } },
      }),
    );
    expect([scene.ticks, scene.costHot]).toEqual([1, true]);
  });
});

describe("sceneOf: parcels and gate lamps", () => {
  const withPr = (status: TaskStatus, runs: LifeInput["gateRuns"] = {}) =>
    base({
      tasks: { T1: task("T1", status, "meera", 7) },
      pullRequests: { "7": { number: 7, state: "open", taskId: "T1" as TaskId } },
      gateRuns: runs,
    });

  it("follows the task: checks at the start, gates one by one, then ready", () => {
    expect(sceneOf(withPr("checks")).parcels).toEqual([{ pr: 7, stage: "start", author: "meera" }]);
    expect(sceneOf(withPr("gates", { a: run(7, "qa", "running") })).parcels[0]?.stage).toBe("qa");
    const atSecurity = sceneOf(
      withPr("gates", { a: run(7, "qa", "passed"), b: run(7, "security", "running") }),
    );
    expect(atSecurity.parcels[0]?.stage).toBe("security");
    expect(atSecurity.lamps).toEqual({ qa: "off", security: "amber", review: "off" });
    expect(sceneOf(withPr("ready_to_merge")).parcels[0]?.stage).toBe("ready");
    expect(sceneOf(withPr("in_progress")).parcels[0]?.stage).toBe("desk");
    expect(sceneOf(withPr("done")).parcels).toEqual([]);
  });

  it("a failed gate shows red; a newer round and a reset run decide again", () => {
    const failed = sceneOf(withPr("gates", { a: run(7, "qa", "failed") }));
    expect(failed.lamps.qa).toBe("red");
    const retried = sceneOf(
      withPr("gates", { a: run(7, "qa", "failed", 1), b: run(7, "qa", "running", 2) }),
    );
    expect(retried.lamps.qa).toBe("amber");
    const reset = sceneOf(
      withPr("gates", {
        a: { ...run(7, "qa", "failed", 2), reset: true },
        b: run(7, "qa", "passed", 1),
      }),
    );
    expect(reset.parcels[0]?.stage).toBe("security");
  });
});

describe("cuesBetween: the one-off moments", () => {
  it("plays nothing on the first look", () => {
    expect(cuesBetween(undefined, base())).toEqual([]);
  });

  it("new documents: the lead and the PM meet at the whiteboard", () => {
    const before = base({ agents: { ...base().agents, pm: agent("pm", "pm", "idle") } });
    const after = {
      ...before,
      spec: { inputs: [{ path: "a", source: "pdf" as const, sha256: "x" }] },
    };
    expect(cuesBetween(before, after)).toEqual([{ kind: "meet", lead: "lead", pm: "pm" }]);
  });

  it("hired agents walk in, stopped ones walk out", () => {
    const before = base();
    const after = base({
      agents: {
        lead: agent("lead", "lead", "working"),
        meera: agent("meera", "frontend-dev", "stopped"),
        kabir: agent("kabir", "backend-dev", "provisioning"),
      },
    });
    expect(cuesBetween(before, after)).toEqual([
      { kind: "leave", agent: "meera" },
      { kind: "arrive", agent: "kabir" },
    ]);
  });

  it("an assigned task: the lead walks over to its dev", () => {
    const before = base({ tasks: { T1: task("T1", "todo") } });
    const after = base({ tasks: { T1: task("T1", "assigned", "meera") } });
    expect(cuesBetween(before, after)).toEqual([{ kind: "handover", lead: "lead", to: "meera" }]);
  });

  it("a sent-back PR flies to its author; a merged one leaves for main", () => {
    const pr = { "7": { number: 7, state: "open" as const, taskId: "T1" as TaskId } };
    const atQa = base({
      tasks: { T1: task("T1", "gates", "meera", 7) },
      pullRequests: pr,
      gateRuns: { a: run(7, "qa", "running") },
    });
    const back = { ...atQa, tasks: { T1: task("T1", "in_progress", "meera", 7) } };
    expect(cuesBetween(atQa, back)).toEqual([{ kind: "bounce", pr: 7, author: "meera" }]);
    const merged = {
      ...atQa,
      tasks: { T1: task("T1", "done", "meera", 7) },
      pullRequests: { "7": { number: 7, state: "merged" as const, taskId: "T1" as TaskId } },
    };
    expect(cuesBetween(atQa, merged)).toEqual([{ kind: "merged", pr: 7 }]);
  });
});
