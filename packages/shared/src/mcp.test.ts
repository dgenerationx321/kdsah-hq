import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { describeZodIssues } from "./errors.js";
import { createTask, proposeTeam, submitGateReport, writeHandoff } from "./mcp.js";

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
