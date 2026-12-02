import { describe, expect, it } from "vitest";
import {
  parseEvent,
  type DraftMilestonesState,
  type DraftTasksState,
  type StoredEvent,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { draftMilestonesProjection, draftTasksProjection } from "./plan-draft.js";

/** The lead's draft plan (ADR 0025). */

let id = 0;
const ev = (
  type: keyof typeof EVENT_FIXTURES,
  overrides: Record<string, unknown> = {},
): StoredEvent => {
  id += 1;
  return {
    ...parseEvent({ ...EVENT_FIXTURES[type], ...overrides }),
    id,
    at: "2026-12-03T10:00:00.000Z",
    actor: "hq",
  };
};

const tasksAfter = (events: StoredEvent[]) =>
  events.reduce<DraftTasksState>((s, e) => draftTasksProjection.apply(s, e), {});
const milestonesAfter = (events: StoredEvent[]) =>
  events.reduce<DraftMilestonesState>((s, e) => draftMilestonesProjection.apply(s, e), {});

describe("draft plan (ADR 0025)", () => {
  it("collects drafted milestones and tasks, applies revisions and removals", () => {
    const events = [
      ev("plan.milestone.drafted"),
      ev("plan.task.drafted"),
      ev("plan.task.drafted", { taskId: "M1-T02", title: "Add the readme", needs: ["M1-T01"] }),
      ev("plan.task.revised", { taskId: "M1-T02", changes: { size: "M", files: ["README.md"] } }),
      ev("plan.task.removed", { taskId: "M1-T01" }),
    ];
    expect(Object.keys(milestonesAfter(events))).toEqual(["M1"]);
    const tasks = tasksAfter(events);
    expect(Object.keys(tasks)).toEqual(["M1-T02"]);
    expect(tasks["M1-T02"]).toMatchObject({
      size: "M",
      files: ["README.md"],
      needs: ["M1-T01"],
      title: "Add the readme",
      implements: [],
    });
  });

  it("lets approved parts leave the draft: plan.created for milestones, task.created for tasks", () => {
    const events = [
      ev("plan.milestone.drafted"),
      ev("plan.task.drafted"),
      ev("plan.created", {
        milestones: [
          { milestoneId: "M1", title: "Walking skeleton", position: 0, acceptance: ["x ok"] },
        ],
      }),
      ev("task.created"),
    ];
    expect(milestonesAfter(events)).toEqual({});
    expect(tasksAfter(events)).toEqual({});
  });

  it("replaces a milestone drafted again (a revision) and removes one on request", () => {
    const after = milestonesAfter([
      ev("plan.milestone.drafted"),
      ev("plan.milestone.drafted", {
        title: "Walking skeleton v2",
        goal: "A shell with CI and one page.",
      }),
    ]);
    expect(after.M1).toMatchObject({
      title: "Walking skeleton v2",
      goal: "A shell with CI and one page.",
    });
    expect(milestonesAfter([ev("plan.milestone.drafted"), ev("plan.milestone.removed")])).toEqual(
      {},
    );
    expect(() => milestonesAfter([ev("plan.milestone.removed")])).toThrow(/does not exist/u);
  });

  it("refuses a task drafted twice, and changes to a task that is not in the draft", () => {
    expect(() => tasksAfter([ev("plan.task.drafted"), ev("plan.task.drafted")])).toThrow(
      /already exists/u,
    );
    expect(() => tasksAfter([ev("plan.task.revised")])).toThrow(/does not exist/u);
    expect(() => tasksAfter([ev("plan.task.removed")])).toThrow(/does not exist/u);
  });
});
