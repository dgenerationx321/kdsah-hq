import { describe, expect, it } from "vitest";
import { parseEvent, type StoredEvent, type TaskNumbersState } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { taskNumbersProjection } from "./task-numbers.js";

/** P2-07: the highest task number per milestone (ADR 0025, 0034). */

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

const after = (events: StoredEvent[]) =>
  events.reduce<TaskNumbersState>((s, e) => taskNumbersProjection.apply(s, e), {});

describe("taskNumbers", () => {
  it("keeps the highest number drafted or created, never lowered by a removal", () => {
    const state = after([
      ev("plan.task.drafted", { taskId: "M1-T03" }),
      ev("plan.task.drafted", { taskId: "M1-T01" }),
      ev("plan.task.removed", { taskId: "M1-T03" }),
      ev("task.created", { taskId: "M2-T10", milestoneId: "M2" }),
    ]);
    expect(state).toEqual({
      M1: { milestoneId: "M1", highest: 3 },
      M2: { milestoneId: "M2", highest: 10 },
    });
  });

  it("is keyed by the id's prefix, whatever milestone the event names", () => {
    const state = after([ev("task.created", { taskId: "M2-T05", milestoneId: "M1" })]);
    expect(state).toEqual({ M2: { milestoneId: "M2", highest: 5 } });
  });
});
