import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { describeZodIssues } from "./errors.js";
import {
  askUser,
  checkInbox,
  createMilestone,
  createTask,
  proposeTeam,
  readPlan,
  setMyStatus,
  setPriority,
  submitGateReport,
  updateTask,
  writeHandoff,
} from "./mcp.js";

const validTask = {
  milestoneId: "M2",
  title: "Cart page",
  body: "Cart page with quantity edit and remove, using the cart API.",
  role: "frontend-dev",
  files: ["src/app/cart/**"],
  size: "M",
  acceptance: ["Quantity can be changed"],
};

describe("MCP tool schemas (§2.4)", () => {
  it("accepts the §1.9 team proposal", () => {
    const text = readFileSync(
      resolve(import.meta.dirname, "../test-fixtures/team-proposal.json"),
      "utf8",
    );
    const proposal = proposeTeam.parse(JSON.parse(text));
    expect(proposal.agents).toHaveLength(4);
    expect(proposal.agents[2]?.count).toBe(1);
  });

  it("defaults needs and shared to empty lists", () => {
    const task = createTask.parse(validTask);
    expect(task.needs).toEqual([]);
    expect(task.shared).toEqual([]);
  });

  it("explains a short title and an escaping path in plain sentences", () => {
    const result = createTask.safeParse({ ...validTask, title: "Cart", files: ["../secrets"] });
    if (result.success) throw new Error("expected failure");
    expect(describeZodIssues(result.error.issues)).toEqual([
      "title must be at least 5 characters",
      "files[0] must not contain ..",
    ]);
  });

  it("rejects a lead-only role for a task", () => {
    expect(createTask.safeParse({ ...validTask, role: "lead" }).success).toBe(false);
  });

  it("requires at least one test step in a handoff", () => {
    const result = writeHandoff.safeParse({
      taskId: "M2-T07",
      summary: "Cart page done",
      howToTest: [],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a gate report with findings", () => {
    const report = submitGateReport.parse({
      prNumber: 12,
      verdict: "fail",
      findings: [
        { severity: "critical", file: "src/api/orders.ts", line: 40, message: "No authz" },
      ],
    });
    expect(report.findings).toHaveLength(1);
  });
});

describe("MCP tool inputs not spelled out in §2.4 (ADR 0007)", () => {
  const reasons = (result: {
    success: boolean;
    error?: { issues: Parameters<typeof describeZodIssues>[0] };
  }) =>
    result.success || result.error === undefined ? [] : describeZodIssues(result.error.issues);

  it("check_inbox defaults to 20 messages and caps at 50", () => {
    expect(checkInbox.parse({}).limit).toBe(20);
    expect(checkInbox.safeParse({ limit: 51 }).success).toBe(false);
  });

  it("ask_user needs a real question and at most 6 options", () => {
    expect(askUser.parse({ question: "Should prices include GST?" }).options).toEqual([]);
    expect(reasons(askUser.safeParse({ question: "GST?" }))).toEqual([
      "question must be a full question of at least 10 characters",
    ]);
    expect(
      reasons(
        askUser.safeParse({
          question: "Which colour scheme?",
          options: ["a", "b", "c", "d", "e", "f", "g"],
        }),
      ),
    ).toEqual(["options must offer at most 6 options"]);
  });

  it("read_plan takes an optional milestone id", () => {
    expect(readPlan.parse({})).toEqual({});
    expect(readPlan.safeParse({ milestoneId: "M2" }).success).toBe(true);
    expect(readPlan.safeParse({ milestoneId: "two" }).success).toBe(false);
  });

  it("set_priority lists each task once", () => {
    expect(setPriority.safeParse({ taskIds: ["M2-T07", "M2-T03"] }).success).toBe(true);
    expect(reasons(setPriority.safeParse({ taskIds: ["M2-T07", "M2-T07"] }))).toEqual([
      "taskIds must not list a task twice",
    ]);
  });

  it("set_my_status keeps the office line short", () => {
    expect(reasons(setMyStatus.safeParse({ text: "x".repeat(121) }))).toEqual([
      "text must be at most 120 characters",
    ]);
  });

  it("create_milestone needs a goal and acceptance (ADR 0025)", () => {
    const ok = {
      milestoneId: "M1",
      title: "Walking skeleton",
      goal: "One page and one route deployed",
      acceptance: ["Home page renders"],
    };
    expect(createMilestone.safeParse(ok).success).toBe(true);
    expect(reasons(createMilestone.safeParse({ ...ok, acceptance: [] }))).toEqual([
      "acceptance must have at least one criterion",
    ]);
    expect(createMilestone.safeParse({ ...ok, milestoneId: "first" }).success).toBe(false);
    expect(
      reasons(createMilestone.safeParse({ milestoneId: "M1", title: "Walking skeleton" })),
    ).toEqual(["goal is required", "acceptance is required"]);
  });

  it("create_milestone removes with a reason and nothing else (ADR 0034)", () => {
    expect(
      createMilestone.safeParse({ milestoneId: "M3", remove: true, reason: "Merged into M2" })
        .success,
    ).toBe(true);
    expect(reasons(createMilestone.safeParse({ milestoneId: "M3", remove: true }))).toEqual([
      "reason must say why the milestone goes",
    ]);
    expect(
      reasons(
        createMilestone.safeParse({
          milestoneId: "M3",
          remove: true,
          reason: "Merged into M2",
          title: "Extra",
        }),
      ),
    ).toEqual(["title must be left out when remove is true"]);
  });

  it("create_task accepts the design sections it implements and a reason for an L task", () => {
    const parsed = createTask.parse({
      ...validTask,
      size: "L",
      sizeReason: "One schema migration, cannot split",
      implements: ["§2.4 createTask"],
    });
    expect(parsed.implements).toEqual(["§2.4 createTask"]);
    expect(createTask.parse(validTask).implements).toEqual([]);
  });

  it("update_task names the task and why; removing is explicit", () => {
    expect(
      updateTask.parse({ taskId: "M1-T02", reason: "Split the API", size: "S" }),
    ).toMatchObject({ remove: false, size: "S" });
    expect(
      updateTask.parse({ taskId: "M1-T02", reason: "Merged into T03", remove: true }).remove,
    ).toBe(true);
    expect(reasons(updateTask.safeParse({ taskId: "M1-T02", reason: "no", size: "S" }))).toEqual([
      "reason must say why in at least 5 characters",
    ]);
    // Neither a change nor a removal, or both at once: refused with one plain reason.
    for (const input of [
      { taskId: "M1-T02", reason: "Nothing really" },
      { taskId: "M1-T02", reason: "Both at once", remove: true, size: "S" },
    ]) {
      expect(reasons(updateTask.safeParse(input))).toEqual([
        "remove must be true with no other field, or false with at least one field to change (or discard: true alone)",
      ]);
    }
  });
});
