import { describe, expect, it } from "vitest";
import { parseEvent, type StoredEvent, type TasksState } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { tick } from "../scheduler/tick.js";
import { tasksProjection } from "./tasks.js";

/** OQ-23 default: a reverted task waits for its revert PR to merge (ADR 0042). */

let id = 0;
const ev = (type: keyof typeof EVENT_FIXTURES, over: Record<string, unknown> = {}): StoredEvent => {
  id += 1;
  return {
    ...parseEvent({ ...EVENT_FIXTURES[type], ...over }),
    id,
    at: "2026-12-03T10:00:00.000Z",
    actor: "hq",
  };
};

const done = [
  ev("task.created"),
  ev("task.assigned"),
  ...["in_progress", "checks", "gates", "ready_to_merge", "done"].map((to, i, all) =>
    ev("task.status", { from: i === 0 ? "assigned" : all[i - 1], to }),
  ),
  ev("task.reverted", { prNumber: 1, revertPrNumber: 2 }),
  ev("task.status", { from: "reverted", to: "todo" }),
];

const tasksAfter = (events: StoredEvent[]): TasksState =>
  events.reduce<TasksState>((s, e) => tasksProjection.apply(s, e), {});

describe("revert hold (ADR 0042)", () => {
  it("holds a reverted task until its revert PR merges", () => {
    const held = tasksAfter(done);
    expect(held["M1-T01"]).toMatchObject({ status: "todo", revertPr: 2 });
    const assigned = tick({
      paused: false,
      tasks: held,
      agents: {
        meera: {
          id: "meera",
          name: "Meera",
          role: "frontend-dev",
          cli: "claude-code",
          sandboxMode: "lite",
          status: "idle",
          tokenHash: "0".repeat(64),
          createdAt: "2026-12-03T09:00:00.000Z",
        },
      } as never,
      milestones: {},
      priorities: {},
      limits: { machineFree: 4, projectMaxParallel: 3 },
    });
    expect(assigned).toEqual([]);
    const merged = tasksAfter([
      ...done,
      ev("pr.merged", { prNumber: 2, mergeSha: "9".repeat(40) }),
    ]);
    expect(merged["M1-T01"]?.revertPr).toBeUndefined();
  });

  it("ends the hold with an approved change to the task, never with an unrelated merge", () => {
    const revised = tasksAfter([
      ...done,
      ev("task.revised", {
        taskId: "M1-T01",
        changes: { size: "M" },
        reason: "Rebuild it smaller",
      }),
    ]);
    expect(revised["M1-T01"]?.revertPr).toBeUndefined();
    const unrelated = tasksAfter([
      ...done,
      ev("pr.merged", { prNumber: 9, mergeSha: "8".repeat(40) }),
    ]);
    expect(unrelated["M1-T01"]?.revertPr).toBe(2);
  });
});
