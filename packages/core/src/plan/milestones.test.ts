import { describe, expect, it } from "vitest";
import type { MilestoneRow, TaskRow } from "@kdsah-hq/shared";
import { currentPosition, leadSummary, milestonesDue, type MilestoneInput } from "./milestones.js";

/** P2-12: when a milestone's review is due, the current milestone, the lead's summary (ADR 0040). */

const m = (id: string, position: number, status: MilestoneRow["status"] = "open") =>
  ({ id, title: `Milestone ${id}`, position, acceptance: ["x"], status }) as MilestoneRow;
const t = (id: string, status: TaskRow["status"], over: Partial<TaskRow> = {}) =>
  ({
    id,
    milestoneId: id.split("-")[0],
    title: `Task ${id}`,
    status,
    rounds: 0,
    ...over,
  }) as TaskRow;

const base = (tasks: TaskRow[], over: Partial<MilestoneInput> = {}): MilestoneInput => ({
  milestones: { M1: m("M1", 0), M2: m("M2", 1) },
  tasks: Object.fromEntries(tasks.map((x) => [x.id, x])),
  draftTasks: {},
  planChanges: {},
  milestoneReviews: {},
  ...over,
});

describe("milestonesDue", () => {
  it("is due when every task is done or cancelled — all cancelled too, so later milestones never stall", () => {
    expect(milestonesDue(base([t("M1-T01", "done"), t("M1-T02", "cancelled")]))).toEqual(["M1"]);
    expect(milestonesDue(base([t("M1-T01", "done"), t("M1-T02", "gates")]))).toEqual([]);
    expect(milestonesDue(base([t("M1-T01", "cancelled")]))).toEqual(["M1"]);
    expect(milestonesDue(base([]))).toEqual([]);
  });

  it("waits for a draft task or a pending change in it, and asks once", () => {
    const done = [t("M1-T01", "done")];
    expect(
      milestonesDue(base(done, { draftTasks: { "M1-T05": { milestoneId: "M1" } as never } })),
    ).toEqual([]);
    expect(milestonesDue(base(done, { planChanges: { "M1-T01": {} as never } }))).toEqual([]);
    expect(
      milestonesDue(
        base(done, {
          milestoneReviews: { M1: { milestoneId: "M1", status: "ready", version: 0 } as never },
        }),
      ),
    ).toEqual([]);
  });
});

describe("currentPosition", () => {
  it("is the earliest open milestone; none open means no limit", () => {
    expect(currentPosition({ M1: m("M1", 0, "completed"), M2: m("M2", 1) })).toBe(1);
    expect(currentPosition({ M1: m("M1", 0, "completed") })).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe("leadSummary", () => {
  it("states the plan, the decisions, what waits and the open issues, within its limit", () => {
    const text = leadSummary({
      ...base([t("M1-T01", "done"), t("M2-T01", "blocked", { rounds: 2 })], {
        milestones: { M1: m("M1", 0, "completed"), M2: m("M2", 1) },
      }),
      actions: {
        a1: {
          id: "a1",
          kind: "merge",
          title: "Merge PR #1",
          status: "resolved",
          resolution: "approved",
        } as never,
        a2: { id: "a2", kind: "access", title: "Access to npm", status: "open" } as never,
      },
    });
    expect(text).toContain("- M1 Milestone M1: completed; 1/1 tasks done");
    expect(text).toContain("- merge: Merge PR #1 → approved");
    expect(text).toContain("- access: Access to npm");
    expect(text).toContain("- M2-T01 Task M2-T01: blocked, 2 gate rounds");
    expect(text.split("\n")[1]).toMatch(/^Next: plan the next milestone/u);
    expect(text.length).toBeLessThanOrEqual(6000);
  });
});

describe("leadSummary on a large project", () => {
  it("keeps every section, capped, and leaves finished work out of the open issues", () => {
    const tasks = Array.from({ length: 300 }, (_, i) =>
      t(`M1-T${String(i + 1).padStart(3, "0")}`, i % 2 === 0 ? "done" : "blocked", { rounds: 1 }),
    );
    const actions = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        `a${String(i)}`,
        {
          id: `a${String(i)}`,
          kind: "merge",
          title: `Merge PR #${String(i)}`,
          status: "resolved",
          resolution: "approved",
        },
      ]),
    ) as never;
    const text = leadSummary({ ...base(tasks), actions });
    expect(text).toContain("Open issues:");
    expect(text).toContain("…and 135 more");
    expect(text).not.toContain("M1-T001 Task M1-T001: done");
    expect(text.length).toBeLessThanOrEqual(6000);
  });
});
