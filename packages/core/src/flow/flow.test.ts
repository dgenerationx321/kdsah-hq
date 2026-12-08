import { describe, expect, it } from "vitest";
import type { HqEvent, PR, StoredEvent } from "@kdsah-hq/shared";
import { createEventStore } from "../events/event-store.js";
import { createProjectionEngine } from "../projections/engine.js";
import { HQ_PROJECTIONS } from "../projections/index.js";
import { stored } from "../projections/test-helpers.js";
import { planRecovery } from "../recovery/plan.js";
import { createMemoryStorage } from "../testing/memory-storage.js";
import { eventsForChecks, eventsForGates } from "./gate-flow.js";
import { reconcilePrs, taskIdFromTitle } from "./reconcile-prs.js";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_M = "c".repeat(40);

/** A real engine + store, so every planned event is also checked against the §2.1 rules. */
const world = (setup: StoredEvent[] = []) => {
  const storage = createMemoryStorage();
  const engine = createProjectionEngine({ storage, registrations: HQ_PROJECTIONS });
  engine.rebuild();
  const store = createEventStore({
    storage,
    clock: { now: () => new Date("2026-12-01T10:00:00.000Z") },
    participants: [engine.participant],
  });
  /** A stored fixture back to a plain event (drop the store's id, time and actor). */
  const strip = (e: StoredEvent): HqEvent =>
    Object.fromEntries(
      Object.entries(e).filter(([key]) => key !== "id" && key !== "at" && key !== "actor"),
    ) as HqEvent;
  if (setup.length > 0) store.appendMany(setup.map(strip), { actor: "hq" });
  const apply = (events: HqEvent[]) => {
    if (events.length > 0) store.appendMany(events, { actor: "hq" });
  };
  const state = () => ({
    tasks: engine.state("tasks"),
    agents: engine.state("agents"),
    pullRequests: engine.state("pullRequests"),
    actions: engine.state("actions"),
  });
  return { apply, state };
};

let n = 0;
const ids = { next: () => `id_${String((n += 1)).padStart(6, "0")}` };

const inProgress = () => [
  stored("agent.hired"),
  stored("task.created"),
  stored("task.assigned"),
  stored("task.status", { from: "assigned", to: "in_progress" }),
];

const pr = (overrides: Partial<PR> = {}): PR => ({
  number: 1,
  branch: "meera/M1-T01-add-greeting",
  title: "[M1-T01] Add greeting file",
  state: "open",
  headSha: SHA_A,
  updatedAt: "t",
  ...overrides,
});

describe("taskIdFromTitle", () => {
  it("reads the [task] prefix only", () => {
    expect(taskIdFromTitle("[M2-T07] Cart page")).toBe("M2-T07");
    expect(taskIdFromTitle("Cart page [M2-T07]")).toBeUndefined();
    expect(taskIdFromTitle("[nope] x")).toBeUndefined();
  });
});

describe("reconcilePrs", () => {
  it("records a new PR and moves its task to checks; a second pass adds nothing", () => {
    const w = world(inProgress());
    const first = reconcilePrs(w.state(), [pr()]);
    expect(first.map((e) => e.type)).toEqual(["pr.opened", "task.status"]);
    w.apply(first);
    expect(w.state().tasks["M1-T01"]?.status).toBe("checks");
    expect(reconcilePrs(w.state(), [pr()])).toEqual([]);
  });

  it("sends a task back through checks on a new push", () => {
    const w = world(inProgress());
    w.apply(reconcilePrs(w.state(), [pr()]));
    w.apply([{ type: "task.status", taskId: "M1-T01" as never, from: "checks", to: "gates" }]);
    const events = reconcilePrs(w.state(), [pr({ headSha: SHA_B })]);
    expect(events.map((e) => (e.type === "task.status" ? `${e.from}>${e.to}` : e.type))).toEqual([
      "pr.opened",
      "gates>in_progress",
      "in_progress>checks",
    ]);
    w.apply(events);
    expect(w.state().pullRequests["1"]?.headSha).toBe(SHA_B);
  });

  it("records a merge exactly once and finishes a task that was ready", () => {
    const w = world(inProgress());
    w.apply(reconcilePrs(w.state(), [pr()]));
    w.apply([
      { type: "task.status", taskId: "M1-T01" as never, from: "checks", to: "gates" },
      { type: "task.status", taskId: "M1-T01" as never, from: "gates", to: "ready_to_merge" },
    ]);
    const merged = pr({ state: "merged", mergeSha: SHA_M });
    const events = reconcilePrs(w.state(), [merged]);
    expect(events).toEqual([
      { type: "pr.merged", prNumber: 1, taskId: "M1-T01", mergeSha: SHA_M, by: "user" },
      { type: "task.status", taskId: "M1-T01", from: "ready_to_merge", to: "done" },
    ]);
    w.apply(events);
    expect(reconcilePrs(w.state(), [merged])).toEqual([]);
  });

  it("records a PR merged while HQ was down, even if it never saw it open", () => {
    const w = world(inProgress());
    const events = reconcilePrs(w.state(), [pr({ state: "merged", mergeSha: SHA_M })]);
    // The PR is no longer open, so the task is not sent to checks (nothing left to merge).
    expect(events.map((e) => e.type)).toEqual(["pr.opened", "pr.merged"]);
    w.apply(events);
  });

  it("records a PR without a task id but changes no task", () => {
    const w = world(inProgress());
    const events = reconcilePrs(w.state(), [pr({ number: 9, title: "Bump deps" })]);
    expect(events).toEqual([expect.objectContaining({ type: "pr.opened", prNumber: 9 })]);
    expect(events[0]).not.toHaveProperty("taskId");
  });
});

describe("gate flow", () => {
  const atChecks = () => {
    const w = world(inProgress());
    w.apply(reconcilePrs(w.state(), [pr()]));
    return w;
  };

  it("passing checks lead, with no gates required, to ready_to_merge with one merge item", () => {
    const w = atChecks();
    const task = w.state().tasks["M1-T01"];
    if (task === undefined) throw new Error("task");
    w.apply(eventsForChecks(task, 1, { ok: true, report: { verdict: "pass", findings: [] } }, ids));
    const atGates = w.state().tasks["M1-T01"];
    if (atGates === undefined) throw new Error("task");
    w.apply(eventsForGates(atGates, [], w.state().actions, ids));
    expect(w.state().tasks["M1-T01"]?.status).toBe("ready_to_merge");
    const actions = Object.values(w.state().actions);
    expect(actions).toEqual([
      expect.objectContaining({ kind: "merge", status: "open", prNumber: 1, taskId: "M1-T01" }),
    ]);
    const ready = w.state().tasks["M1-T01"];
    if (ready === undefined) throw new Error("task");
    expect(eventsForGates(ready, [], w.state().actions, ids)).toEqual([]);
  });

  it("failing checks send the task back and count a round", () => {
    const w = atChecks();
    const task = w.state().tasks["M1-T01"];
    if (task === undefined) throw new Error("task");
    w.apply(
      eventsForChecks(
        task,
        1,
        {
          ok: false,
          report: { verdict: "fail", findings: [{ severity: "high", message: "lint failed" }] },
        },
        ids,
      ),
    );
    expect(w.state().tasks["M1-T01"]).toMatchObject({ status: "in_progress", rounds: 1 });
  });

  it("waits in gates while gates are required", () => {
    const w = atChecks();
    w.apply([{ type: "task.status", taskId: "M1-T01" as never, from: "checks", to: "gates" }]);
    const task = w.state().tasks["M1-T01"];
    if (task === undefined) throw new Error("task");
    expect(eventsForGates(task, ["qa"], w.state().actions, ids)).toEqual([]);
  });
});

describe("planRecovery (§2.5, ADR 0006)", () => {
  it("restarts an agent with work whose session died, with a resume prompt", () => {
    const w = world(inProgress());
    const plan = planRecovery(
      w.state(),
      new Map([["meera", false]]),
      new Map([["M1-T01", "Adds hello"]]),
    );
    expect(plan).toEqual([
      expect.objectContaining({ kind: "restart", agentId: "meera", taskId: "M1-T01" }),
    ]);
    const prompt = plan[0]?.kind === "restart" ? plan[0].prompt : "";
    expect(prompt).toContain("M1-T01");
    expect(prompt).toContain("meera/M1-T01-add-greeting");
    expect(prompt).toContain("Adds hello");
  });

  it("leaves a live session alone and does not restart an idle agent without a task", () => {
    const live = world(inProgress());
    expect(planRecovery(live.state(), new Map([["meera", true]]))).toEqual([]);
    const idle = world([
      stored("agent.hired"),
      stored("agent.state", { status: "idle", reason: undefined, resetAt: undefined }),
    ]);
    expect(planRecovery(idle.state(), new Map())).toEqual([]);
  });

  it("restarts an agent stopped with its project or whose session ended with HQ, no other offline one (ADR 0073)", () => {
    const offline = (reason: string) =>
      world([
        ...inProgress(),
        stored("agent.state", { status: "offline", reason, resetAt: undefined }),
      ]);
    expect(planRecovery(offline("project").state(), new Map())).toEqual([
      expect.objectContaining({ kind: "restart", agentId: "meera", taskId: "M1-T01" }),
    ]);
    expect(planRecovery(offline("session_lost").state(), new Map())).toEqual([
      expect.objectContaining({ kind: "restart", agentId: "meera", taskId: "M1-T01" }),
    ]);
    expect(planRecovery(offline("user").state(), new Map())).toEqual([]);
  });

  it("gives the task back (branch kept) when its agent was stopped", () => {
    const w = world([
      ...inProgress(),
      stored("agent.state", { status: "stopped", reason: undefined, resetAt: undefined }),
    ]);
    const plan = planRecovery(w.state(), new Map());
    expect(plan).toEqual([{ kind: "return-task", taskId: "M1-T01", from: "in_progress" }]);
    w.apply([
      {
        type: "task.status",
        taskId: "M1-T01" as never,
        from: "in_progress",
        to: "todo",
        reason: "agent lost",
      },
    ]);
    expect(w.state().tasks["M1-T01"]).toMatchObject({
      status: "todo",
      branch: "meera/M1-T01-add-greeting",
    });
  });

  it("does not restart a paused agent (rate limit, budget)", () => {
    const w = world([
      ...inProgress(),
      stored("agent.state", { status: "paused", reason: "rate_limit", resetAt: undefined }),
    ]);
    expect(planRecovery(w.state(), new Map())).toEqual([]);
  });
});

describe("review of PR #13", () => {
  it("picks up a PR first seen while its task was still assigned, once the task starts", () => {
    const w = world([stored("agent.hired"), stored("task.created"), stored("task.assigned")]);
    const first = reconcilePrs(w.state(), [pr()]);
    expect(first.map((e) => e.type)).toEqual(["pr.opened"]);
    w.apply(first);
    w.apply([
      { type: "task.status", taskId: "M1-T01" as never, from: "assigned", to: "in_progress" },
    ]);
    const later = reconcilePrs(w.state(), [pr()]);
    expect(later).toEqual([
      { type: "task.status", taskId: "M1-T01", from: "in_progress", to: "checks" },
    ]);
  });

  it("does not loop after failed checks: the same head is not checked again until a new push", () => {
    const w = world(inProgress());
    w.apply(reconcilePrs(w.state(), [pr()]));
    const task = w.state().tasks["M1-T01"];
    if (task === undefined) throw new Error("task");
    w.apply(
      eventsForChecks(task, 1, { ok: false, report: { verdict: "fail", findings: [] } }, ids),
    );
    expect(w.state().pullRequests["1"]?.checkedSha).toBe(SHA_A);
    expect(reconcilePrs(w.state(), [pr()])).toEqual([]);
    expect(reconcilePrs(w.state(), [pr({ headSha: SHA_B })]).map((e) => e.type)).toEqual([
      "pr.opened",
      "task.status",
    ]);
  });

  it("sends red checks back to the author with the output (ADR 0029)", () => {
    const w = world(inProgress());
    w.apply(reconcilePrs(w.state(), [pr()]));
    const task = w.state().tasks["M1-T01"];
    if (task === undefined) throw new Error("task");
    const output = `lint failed\n${"x".repeat(5000)}\nsrc/a.ts:3 the real error`;
    const events = eventsForChecks(
      task,
      1,
      { ok: false, report: { verdict: "fail", findings: [{ severity: "high", message: output }] } },
      ids,
    );
    const message = events.find((e) => e.type === "message.sent");
    expect(message).toMatchObject({ fromId: "hq", toId: task.assignee, kind: "info" });
    const body = message?.type === "message.sent" ? message.body : "";
    expect(body.length).toBeLessThanOrEqual(4000);
    expect(body).toMatch(/^HQ's checks failed on your PR #1 \(task M1-T01\)/u);
    expect(body).toContain("src/a.ts:3 the real error");
    expect(body).toContain("lint failed"); // which check failed survives the shortening
    w.apply(events);
    const green = eventsForChecks(
      task,
      1,
      { ok: true, report: { verdict: "pass", findings: [] } },
      ids,
    );
    expect(green.some((e) => e.type === "message.sent")).toBe(false);
  });

  it("resolves the open merge item when the PR is merged outside HQ", () => {
    const w = world(inProgress());
    w.apply(reconcilePrs(w.state(), [pr()]));
    const task = w.state().tasks["M1-T01"];
    if (task === undefined) throw new Error("task");
    w.apply(eventsForChecks(task, 1, { ok: true, report: { verdict: "pass", findings: [] } }, ids));
    const atGates = w.state().tasks["M1-T01"];
    if (atGates === undefined) throw new Error("task");
    w.apply(eventsForGates(atGates, [], w.state().actions, ids));
    const events = reconcilePrs(w.state(), [pr({ state: "merged", mergeSha: SHA_M })]);
    expect(events.map((e) => e.type)).toEqual(["pr.merged", "task.status", "action.resolved"]);
    w.apply(events);
    expect(Object.values(w.state().actions).every((a) => a.status === "resolved")).toBe(true);
  });

  it("restarts an agent with several active tasks once, for the task it was furthest into", () => {
    const w = world([
      ...inProgress(),
      stored("task.created", { taskId: "M1-T02", title: "Second task here" }),
      stored("task.assigned", { taskId: "M1-T02", branch: "meera/M1-T02-second" }),
    ]);
    const plan = planRecovery(w.state(), new Map([["meera", false]]));
    expect(plan).toEqual([
      expect.objectContaining({ kind: "restart", agentId: "meera", taskId: "M1-T01" }),
    ]);
  });
});
