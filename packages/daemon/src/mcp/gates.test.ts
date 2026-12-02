import { afterEach, describe, expect, it } from "vitest";
import { createAgentWorld, fixtureEvent, resultJson, resultText } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";
import { gateRules } from "./tools/gates.js";

/** P2-11: gate reports over Team MCP (§1.8 `submit_gate_report`, ADR 0030). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const HEAD = "1".repeat(40);

const status = (from: string, to: string) =>
  fixtureEvent("task.status", { taskId: "M1-T01", from, to });

/** M1-T01 (meera's) with PR #1 in `gates`; QA (quinn) and Review (rex) asked to review it. */
const gatesWorld = async () => {
  const w = await createAgentWorld(h);
  const quinn = w.hire("quinn", "qa");
  const rex = w.hire("rex", "reviewer");
  w.runtime.store.appendMany(
    [
      status("assigned", "in_progress"),
      fixtureEvent("pr.opened", { headSha: HEAD }),
      status("in_progress", "checks"),
      status("checks", "gates"),
      fixtureEvent("gate.started", {
        prNumber: 1,
        gate: "qa",
        runId: "run_qa_1",
        round: 1,
        agentId: "quinn",
        headSha: HEAD,
      }),
      fixtureEvent("gate.started", {
        prNumber: 1,
        gate: "review",
        runId: "run_rv_1",
        round: 1,
        agentId: "rex",
        headSha: HEAD,
      }),
    ],
    { actor: "hq" },
  );
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) =>
    (await w.mcp(token)).callTool({ name, arguments: args });
  return { ...w, quinn, rex, call };
};

describe("gate reports (ADR 0030)", () => {
  it("shows a gate agent the PR it was asked to review", async () => {
    const w = await gatesWorld();
    const mine = resultJson<{ reviews: { prNumber: number; gate: string; branch: string }[] }>(
      await w.call(w.quinn, "get_my_task"),
    );
    expect(mine.reviews).toEqual([
      expect.objectContaining({ prNumber: 1, gate: "qa", round: 1, headSha: HEAD }),
    ]);
  });

  it("records a pass from the agent asked; refuses everyone else", async () => {
    const w = await gatesWorld();
    const pass = { prNumber: 1, verdict: "pass", findings: [] };
    expect(resultText(await w.call(w.tokens.meera, "submit_gate_report", pass))).toMatch(
      /Your role \(frontend-dev\) may not call submit_gate_report/u,
    );
    expect(
      resultJson<{ recorded: string }>(await w.call(w.quinn, "submit_gate_report", pass)).recorded,
    ).toBe("pass");
    expect(w.runtime.engine.state("gateRuns").run_qa_1?.status).toBe("passed");
    // Its run is done: a second report has nothing to answer.
    expect(resultText(await w.call(w.quinn, "submit_gate_report", pass))).toMatch(
      /HQ has not asked you to review PR #1/u,
    );
  });

  it("enforces the role's blocking rules and sends a fail back to the author", async () => {
    const w = await gatesWorld();
    const medium = { severity: "medium", message: "Long function" };
    expect(
      resultText(
        await w.call(w.quinn, "submit_gate_report", {
          prNumber: 1,
          verdict: "fail",
          findings: [medium],
        }),
      ),
    ).toMatch(/A fail needs at least one finding of severity critical or high/u);
    const high = {
      severity: "high",
      file: "src/hello.txt",
      line: 1,
      message: "Wrong text",
      fix: "Say hello",
    };
    await w.call(w.rex, "submit_gate_report", { prNumber: 1, verdict: "fail", findings: [high] });
    expect(w.runtime.engine.state("tasks")["M1-T01"]?.status).toBe("in_progress");
    const told = Object.values(w.runtime.engine.state("messages")).find(
      (m) => m.toId === "meera" && m.fromId === "hq",
    );
    expect(told?.body).toContain("- [high] src/hello.txt:1: Wrong text (fix: Say hello)");
  });

  it("reads each gate's rules from its role file and the project's round limit", () => {
    expect(gateRules("security-engineer", undefined)).toEqual({
      canBlock: true,
      blockOn: ["critical", "high"],
      maxRounds: 2,
    });
    expect(gateRules("reviewer", 2).maxRounds).toBe(2);
    expect(gateRules("reviewer", 9).maxRounds).toBe(3);
    expect(gateRules("frontend-dev", undefined).canBlock).toBe(false);
  });
});
