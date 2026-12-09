import { describe, expect, it } from "vitest";
import type { AgentId, AgentStatus, MilestoneId, TaskId, TaskStatus } from "@kdsah-hq/shared";
import { achievementsOf, cuesBetween, sceneOf, type LifeInput } from "./director.js";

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

/** A team with every gate role, so every gate runs. */
const TEAM: Agents = {
  lead: agent("lead", "lead", "working"),
  meera: agent("meera", "frontend-dev", "working"),
  qa1: agent("qa1", "qa", "idle"),
  sec1: agent("sec1", "security-engineer", "idle"),
  rev1: agent("rev1", "reviewer", "idle"),
};

const base = (over: Partial<LifeInput> = {}): LifeInput => ({
  agents: TEAM,
  tasks: {},
  pullRequests: {},
  gateRuns: {},
  actions: {},
  milestones: {},
  spec: undefined,
  budgetHot: false,
  ...over,
});

const task = (
  id: string,
  status: TaskStatus,
  assignee?: string,
  prNumber?: number,
  over: object = {},
) => ({ id, status, assignee, prNumber, ...over }) as LifeInput["tasks"][string];

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);

const pr = (state: "open" | "merged" | "closed" = "open"): LifeInput["pullRequests"] => ({
  "7": { number: 7, state, headSha: HEAD, taskId: "T1" as TaskId },
});

const run = (gate: string, status: string, round = 1, headSha: string = HEAD) =>
  ({ prNumber: 7, gate, status, round, startedAt: "t1", headSha }) as LifeInput["gateRuns"][string];

const withPr = (
  status: TaskStatus,
  runs: LifeInput["gateRuns"] = {},
  over: Partial<LifeInput> = {},
): LifeInput =>
  base({
    tasks: { T1: task("T1", status, "meera", 7) },
    pullRequests: pr(),
    gateRuns: runs,
    ...over,
  });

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
    ["stuck", { place: "pace", pose: "stand", bubble: "stuck" }],
    ["offline", { place: "away", pose: "stand" }],
  ])("%s", (status, look) => {
    const scene = sceneOf(
      base({
        agents: { a: agent("a", "backend-dev", status, { resetAt: "2026-12-05T11:00:00Z" }) },
      }),
    );
    expect(scene.agents[0]).toEqual({ id: "a", ...look });
  });

  it("an agent waiting on the lead's answer shows no alert (ADR 0087)", () => {
    const scene = sceneOf(
      base({ agents: { a: agent("a", "backend-dev", "needs_input", { reason: "ask_lead" }) } }),
    );
    expect(scene.agents[0]).toEqual({ id: "a", place: "desk", pose: "typing" });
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
    const open = { x: { status: "open" as const, agentId: "meera" as AgentId } };
    const scene = sceneOf(base({ actions: open }));
    expect(scene.agents.find((a) => a.id === "meera")?.bubble).toBe("alert");
    expect(scene.inboxDot).toBe(true);
    const done = { x: { status: "resolved" as const, agentId: "meera" as AgentId } };
    expect(sceneOf(base({ actions: done })).inboxDot).toBe(false);
  });

  it("ticks done milestones and turns the cost meter red near the budget", () => {
    const scene = sceneOf(
      base({
        budgetHot: true,
        milestones: {
          M1: { id: "M1" as MilestoneId, status: "completed" },
          M2: { id: "M2" as MilestoneId, status: "open" },
        },
      }),
    );
    expect([scene.ticks, scene.costHot]).toEqual([1, true]);
  });
});

describe("sceneOf: parcels and gate lamps", () => {
  it("follows the task: checks at the start, gates one by one, then ready", () => {
    expect(sceneOf(withPr("checks")).parcels).toEqual([{ pr: 7, stage: "start", author: "meera" }]);
    expect(sceneOf(withPr("gates", { a: run("qa", "running") })).parcels[0]?.stage).toBe("qa");
    const atSecurity = sceneOf(
      withPr("gates", { a: run("qa", "passed"), b: run("security", "running") }),
    );
    expect(atSecurity.parcels[0]?.stage).toBe("security");
    expect(atSecurity.lamps).toEqual({ qa: "off", security: "amber", review: "off" });
    expect(sceneOf(withPr("ready_to_merge")).parcels[0]?.stage).toBe("ready");
    expect(sceneOf(withPr("in_progress")).parcels[0]?.stage).toBe("desk");
    expect(sceneOf(withPr("done")).parcels).toEqual([]);
  });

  it("a failed gate shows red; a newer round and a reset run decide again", () => {
    expect(sceneOf(withPr("gates", { a: run("qa", "failed") })).lamps.qa).toBe("red");
    const retried = sceneOf(
      withPr("gates", { a: run("qa", "failed", 1), b: run("qa", "running", 2) }),
    );
    expect(retried.lamps.qa).toBe("amber");
    const reset = sceneOf(
      withPr("gates", {
        a: { ...run("qa", "failed", 2), reset: true },
        b: run("qa", "passed", 1),
      }),
    );
    expect(reset.parcels[0]?.stage).toBe("security");
  });

  it("runs for an older push do not count: a new push waits at the first gate", () => {
    const pushed = sceneOf(
      withPr("gates", { a: run("qa", "passed", 1, OLD), b: run("security", "failed", 1, OLD) }),
    );
    expect(pushed.parcels[0]?.stage).toBe("qa");
    expect(pushed.lamps.qa).toBe("amber");
  });

  it("only the gates this team runs: no security engineer, no Security stop", () => {
    const noSecurity = Object.fromEntries(Object.entries(TEAM).filter(([id]) => id !== "sec1"));
    const scene = sceneOf(withPr("gates", { a: run("qa", "passed") }, { agents: noSecurity }));
    expect(scene.parcels[0]?.stage).toBe("review");
    expect(scene.lamps.security).toBe("off");
  });

  it("a blocked task's parcel stays where it was; a PR without a task carries none", () => {
    const blocked = base({
      tasks: { T1: task("T1", "blocked", "meera", 7, { blockedFrom: "ready_to_merge" }) },
      pullRequests: pr(),
    });
    expect(sceneOf(blocked).parcels[0]?.stage).toBe("ready");
    const revert = base({ pullRequests: { "7": { number: 7, state: "open", headSha: HEAD } } });
    expect(sceneOf(revert).parcels).toEqual([]);
  });
});

describe("cuesBetween: the one-off moments", () => {
  it("plays nothing on the first look", () => {
    expect(cuesBetween(undefined, base())).toEqual([]);
  });

  it("new documents: the lead and the PM meet at the whiteboard", () => {
    const before = base({ agents: { ...TEAM, pm: agent("pm", "pm", "idle") } });
    const after = {
      ...before,
      spec: { inputs: [{ path: "a", source: "pdf" as const, sha256: "x" }] },
    };
    expect(cuesBetween(before, after)).toEqual([{ kind: "meet", lead: "lead", pm: "pm" }]);
  });

  it("hired agents walk in (stopped ones are walked out by the office itself)", () => {
    const after = base({
      agents: {
        ...TEAM,
        meera: agent("meera", "frontend-dev", "stopped"),
        kabir: agent("kabir", "backend-dev", "provisioning"),
      },
    });
    expect(cuesBetween(base(), after)).toEqual([{ kind: "arrive", agent: "kabir" }]);
  });

  it("assigned tasks: the lead walks over to each dev", () => {
    const before = base({ tasks: { T1: task("T1", "todo"), T2: task("T2", "todo") } });
    const after = base({
      tasks: { T1: task("T1", "assigned", "meera"), T2: task("T2", "assigned", "qa1") },
    });
    expect(cuesBetween(before, after)).toEqual([
      { kind: "handover", lead: "lead", to: "meera" },
      { kind: "handover", lead: "lead", to: "qa1" },
    ]);
  });

  it("a sent-back PR flies to its author: from a gate, from checks, or from ready", () => {
    const back = withPr("in_progress");
    for (const before of [
      withPr("gates", { a: run("qa", "running") }),
      withPr("checks"),
      withPr("ready_to_merge"),
    ]) {
      expect(cuesBetween(before, back)).toEqual([{ kind: "bounce", pr: 7, author: "meera" }]);
    }
    // Pushed again while at a gate (back to checks in one batch): no flight back.
    expect(cuesBetween(withPr("gates", { a: run("qa", "running") }), withPr("checks"))).toEqual([]);
  });

  it("a merged PR leaves for main; a closed one just goes", () => {
    const atQa = withPr("gates", { a: run("qa", "running") });
    const merged = {
      ...atQa,
      tasks: { T1: task("T1", "done", "meera", 7) },
      pullRequests: pr("merged"),
    };
    expect(cuesBetween(atQa, merged)).toEqual([
      { kind: "merged", pr: 7 },
      { kind: "earned", achievement: "firstMerge" },
    ]);
    const closed = {
      ...atQa,
      tasks: { T1: task("T1", "cancelled", "meera", 7) },
      pullRequests: pr("closed"),
    };
    expect(cuesBetween(atQa, closed)).toEqual([]);
  });
});

describe("milestones and achievements (§1.15)", () => {
  const ms = (status: "open" | "completed") => ({
    M1: { id: "M1" as MilestoneId, status },
  });

  it("a milestone done celebrates; a clean one earns zero-failure", () => {
    const tasks = {
      T1: task("T1", "done", "meera", undefined, { milestoneId: "M1", rounds: 0 }),
      T2: task("T2", "done", "meera", undefined, { milestoneId: "M1", rounds: 0 }),
    };
    const before = base({ tasks, milestones: ms("open") });
    const after = base({ tasks, milestones: ms("completed") });
    expect(cuesBetween(before, after)).toEqual([
      { kind: "celebrate" },
      { kind: "earned", achievement: "zeroFailureMilestone" },
    ]);
    // A failed run on one task's PR: done, but not clean (whatever its rounds say after a revert).
    const withPr7 = { ...tasks, T2: { ...tasks.T2, prNumber: 7 } };
    const prs = {
      "7": { number: 7, state: "merged" as const, headSha: HEAD, taskId: "T2" as TaskId },
    };
    expect(
      achievementsOf(
        base({
          tasks: withPr7,
          pullRequests: prs,
          gateRuns: { a: run("qa", "failed") },
          milestones: ms("completed"),
        }),
      ),
    ).toEqual(["firstMerge"]);
    // A reset run does not count.
    expect(
      achievementsOf(
        base({
          tasks: withPr7,
          pullRequests: prs,
          gateRuns: { a: { ...run("qa", "failed"), reset: true } },
          milestones: ms("completed"),
        }),
      ),
    ).toEqual(["firstMerge", "zeroFailureMilestone"]);
    // Merged twice (reverted and done again): not clean.
    const twice = {
      ...prs,
      "8": { number: 8, state: "merged" as const, headSha: HEAD, taskId: "T2" as TaskId },
    };
    expect(
      achievementsOf(base({ tasks: withPr7, pullRequests: twice, milestones: ms("completed") })),
    ).toEqual(["firstMerge"]);
  });

  it("the first merge and a hundred tasks done", () => {
    const many = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        `T${String(i)}`,
        task(`T${String(i)}`, "done", "meera", undefined, { milestoneId: "M9", rounds: 1 }),
      ]),
    );
    expect(achievementsOf(base({ tasks: many, pullRequests: pr("merged") }))).toEqual([
      "firstMerge",
      "hundredTasks",
    ]);
    expect(achievementsOf(base())).toEqual([]);
  });
});
