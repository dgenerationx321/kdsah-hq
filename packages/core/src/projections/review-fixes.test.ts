import { createMemoryStorage } from "../testing/memory-storage.js";
import { describe, expect, it } from "vitest";
import { agentsProjection } from "./agents.js";
import { createProjectionEngine } from "./engine.js";
import { PHASE0_PROJECTIONS } from "./index.js";
import { pullRequestsProjection } from "./pull-requests.js";
import { tasksProjection, type TasksState } from "./tasks.js";
import { stored } from "./test-helpers.js";

/** Regression tests for the independent review of PR #6. */

const apply = (state: TasksState, ...events: ReturnType<typeof stored>[]): TasksState =>
  events.reduce((s, e) => tasksProjection.apply(s, e), state);

const inProgressWithPr = (): TasksState =>
  apply(
    {},
    stored("task.created"),
    stored("task.assigned"),
    stored("task.status", { from: "assigned", to: "in_progress" }),
    stored("pr.opened"),
  );

describe("rounds", () => {
  it("count a failed round once, however many gates fail in it", () => {
    const state = apply(
      inProgressWithPr(),
      stored("gate.failed", { gate: "qa", round: 1 }),
      stored("gate.failed", { gate: "security", round: 1 }),
      stored("gate.failed", { gate: "review", round: 1 }),
    );
    expect(state["M1-T01"]?.rounds).toBe(1);
  });

  it("count failed checks, recorded as gate 'checks'", () => {
    const state = apply(
      inProgressWithPr(),
      stored("gate.failed", { gate: "checks", round: 1 }),
      stored("gate.failed", { gate: "checks", round: 2 }),
    );
    expect(state["M1-T01"]?.rounds).toBe(2);
  });
});

describe("restarting a task", () => {
  it("after a revert starts a fresh attempt: no assignee, branch or PR, rounds reset", () => {
    const done = apply(
      inProgressWithPr(),
      stored("gate.failed", { round: 1 }),
      stored("task.status", { from: "in_progress", to: "checks" }),
      stored("task.status", { from: "checks", to: "gates" }),
      stored("task.status", { from: "gates", to: "ready_to_merge" }),
      stored("task.status", { from: "ready_to_merge", to: "done" }),
    );
    const restarted = apply(
      done,
      stored("task.reverted"),
      stored("task.status", { from: "reverted", to: "todo" }),
    );
    const row = restarted["M1-T01"];
    expect(row).toMatchObject({ status: "todo", rounds: 0 });
    expect(row).not.toHaveProperty("assignee");
    expect(row).not.toHaveProperty("branch");
    expect(row).not.toHaveProperty("prNumber");
  });

  it("when its agent is lost while blocked from in_progress goes back to todo, branch kept", () => {
    const blocked = apply(
      inProgressWithPr(),
      stored("task.status", { from: "in_progress", to: "blocked" }),
    );
    const row = apply(blocked, stored("task.status", { from: "blocked", to: "todo" }))["M1-T01"];
    expect(row).toMatchObject({ status: "todo", branch: "meera/M1-T01-add-greeting" });
    expect(row).not.toHaveProperty("assignee");
    expect(row).not.toHaveProperty("blockedFrom");
  });
});

describe("pull request task link", () => {
  it("survives a new push that does not repeat the task id", () => {
    const opened = pullRequestsProjection.apply({}, stored("pr.opened"));
    const pushed = pullRequestsProjection.apply(
      opened,
      stored("pr.opened", { taskId: undefined, headSha: "e".repeat(40) }),
    );
    expect(pushed["1"]).toMatchObject({ taskId: "M1-T01", headSha: "e".repeat(40) });
  });
});

describe("agent session id", () => {
  it("is dropped when the session is gone (offline or stopped)", () => {
    const working = agentsProjection.apply(
      agentsProjection.apply({}, stored("agent.hired")),
      stored("agent.state", {
        status: "working",
        reason: undefined,
        resetAt: undefined,
        sessionId: "s-1",
      }),
    );
    expect(working.meera?.sessionId).toBe("s-1");
    const idle = agentsProjection.apply(
      working,
      stored("agent.state", { status: "idle", reason: undefined, resetAt: undefined }),
    );
    expect(idle.meera?.sessionId).toBe("s-1");
    const offline = agentsProjection.apply(
      idle,
      stored("agent.state", { status: "offline", reason: undefined, resetAt: undefined }),
    );
    expect(offline.meera).not.toHaveProperty("sessionId");
  });
});

describe("engine robustness", () => {
  it("falls back to a full replay when a snapshot is damaged", () => {
    const storage = createMemoryStorage();
    const first = createProjectionEngine({ storage, registrations: PHASE0_PROJECTIONS });
    first.rebuild();
    storage.putSnapshot({
      projection: "tasks",
      lastEventId: 0,
      version: 1,
      state: "{trunc",
      at: "2026-11-30T12:00:00.000Z",
    });
    const engine = createProjectionEngine({ storage, registrations: PHASE0_PROJECTIONS });
    expect(() => {
      engine.rebuild();
    }).not.toThrow();
    expect(engine.state("tasks")).toEqual({});
  });

  it("rebuilds with no registrations", () => {
    const engine = createProjectionEngine({ storage: createMemoryStorage(), registrations: {} });
    expect(() => {
      engine.rebuild();
    }).not.toThrow();
  });
});
