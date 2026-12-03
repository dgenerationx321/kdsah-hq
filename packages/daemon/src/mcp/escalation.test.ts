import { afterEach, describe, expect, it } from "vitest";
import { createAgentWorld, fixtureEvent } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

/** OQ-22 default: what the user can do with an escalation item (ADR 0041). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const HEAD = "2".repeat(40);
const REPORT = { verdict: "fail", findings: [] };

/** M1-T01 (meera's) with PR #1 back in progress after five failed QA rounds, and its escalation item. */
const escalationWorld = async () => {
  const w = await createAgentWorld(h);
  w.runtime.store.appendMany(
    [
      fixtureEvent("task.status", { taskId: "M1-T01", from: "assigned", to: "in_progress" }),
      fixtureEvent("pr.opened", { headSha: HEAD }),
      // HQ's checks passed on the newest push (merge anyway needs that, ADR 0041).
      fixtureEvent("gate.passed", {
        prNumber: 1,
        gate: "checks",
        runId: "run_checks_1",
        round: 1,
        report: { verdict: "pass", findings: [] },
      }),
      ...[1, 2, 3, 4, 5].map((round) =>
        fixtureEvent("gate.failed", {
          prNumber: 1,
          gate: "qa",
          runId: `run_qa_${String(round)}`,
          round,
          report: REPORT,
        }),
      ),
      fixtureEvent("action.created", {
        actionId: "act_escalate_1",
        kind: "escalation",
        title: "M1-T01 keeps failing the QA gate",
        taskId: "M1-T01",
        prNumber: 1,
        ref: "M1-T01:qa",
      }),
    ],
    { actor: "hq" },
  );
  const inbox = (to: string) =>
    Object.values(w.runtime.engine.state("messages"))
      .filter((m) => m.toId === to)
      .map((m) => m.body);
  return { ...w, inbox };
};

describe("escalation choices (ADR 0041)", () => {
  it("send back: the note reaches author and lead, and the QA rounds start again", async () => {
    const w = await escalationWorld();
    const res = await w.resolve("act_escalate_1", {
      decision: "answer",
      payload: { choice: "send_back", note: "Write the missing cart test first" },
    });
    expect(res.status).toBe(200);
    expect(w.inbox("meera")).toContainEqual(
      expect.stringContaining("Write the missing cart test first"),
    );
    expect(w.inbox("lead")).toContainEqual(expect.stringContaining("Its QA rounds start again"));
    const runs = Object.values(w.runtime.engine.state("gateRuns")).filter((r) => r.gate === "qa");
    expect(runs.every((r) => r.reset === true)).toBe(true);
    expect(w.runtime.engine.state("actions").act_escalate_1?.resolution).toBe("answered");
  });

  it("merge anyway: the task goes to its merge item, recorded as overriding the gate", async () => {
    const w = await escalationWorld();
    const res = await w.resolve("act_escalate_1", {
      decision: "answer",
      payload: { choice: "merge_anyway" },
    });
    expect(res.status).toBe(200);
    expect(w.runtime.engine.state("tasks")["M1-T01"]?.status).toBe("ready_to_merge");
    const merge = Object.values(w.runtime.engine.state("actions")).find((a) => a.kind === "merge");
    expect(merge).toMatchObject({ status: "open", taskId: "M1-T01", prNumber: 1 });
    expect(w.inbox("meera")).toContainEqual(expect.stringContaining("despite the QA gate"));
  });

  it("abandon: the task is cancelled, its branch kept", async () => {
    const w = await escalationWorld();
    const res = await w.resolve("act_escalate_1", {
      decision: "answer",
      payload: { choice: "abandon" },
    });
    expect(res.status).toBe(200);
    expect(w.runtime.engine.state("tasks")["M1-T01"]).toMatchObject({
      status: "cancelled",
      branch: expect.any(String) as string,
    });
  });

  it("refuses another decision kind or a bad choice before the passkey is used", async () => {
    const w = await escalationWorld();
    expect((await w.resolve("act_escalate_1", { decision: "approve" })).status).toBe(400);
    const bad = await w.resolve("act_escalate_1", {
      decision: "answer",
      payload: { choice: "send_back" },
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toMatch(/note/u);
  });

  it("merge anyway is refused while the newest push is unchecked or another gate failed on it", async () => {
    const w = await escalationWorld();
    // A new push, not checked yet.
    w.runtime.store.append(fixtureEvent("pr.opened", { headSha: "3".repeat(40) }), { actor: "hq" });
    const unchecked = await w.resolve("act_escalate_1", {
      decision: "answer",
      payload: { choice: "merge_anyway" },
    });
    expect(unchecked.status).toBe(409);
    expect(((await unchecked.json()) as { message: string }).message).toMatch(
      /has not passed HQ's checks/u,
    );

    const w2 = await (async () => {
      await h.cleanup();
      h = createHarness();
      return escalationWorld();
    })();
    w2.runtime.store.appendMany(
      [
        fixtureEvent("gate.started", {
          prNumber: 1,
          gate: "security",
          runId: "run_sec_1",
          round: 1,
          agentId: "ravi",
          headSha: HEAD,
        }),
        fixtureEvent("gate.failed", {
          prNumber: 1,
          gate: "security",
          runId: "run_sec_1",
          round: 1,
          report: REPORT,
        }),
      ],
      { actor: "hq" },
    );
    const other = await w2.resolve("act_escalate_1", {
      decision: "answer",
      payload: { choice: "merge_anyway" },
    });
    expect(other.status).toBe(409);
    expect(((await other.json()) as { message: string }).message).toMatch(
      /also failed the Security gate/u,
    );
  });

  it("abandon withdraws an open merge item and ends running reviews", async () => {
    const w = await escalationWorld();
    w.runtime.store.appendMany(
      [
        fixtureEvent("gate.started", {
          prNumber: 1,
          gate: "review",
          runId: "run_rv_9",
          round: 6,
          agentId: "ravi",
          headSha: HEAD,
        }),
        fixtureEvent("action.created", {
          actionId: "act_merge_1",
          kind: "merge",
          title: "Merge [M1-T01]",
          taskId: "M1-T01",
          prNumber: 1,
        }),
      ],
      { actor: "hq" },
    );
    await w.resolve("act_escalate_1", { decision: "answer", payload: { choice: "abandon" } });
    expect(w.runtime.engine.state("actions").act_merge_1?.resolution).toBe("denied");
    expect(w.runtime.engine.state("gateRuns").run_rv_9?.status).toBe("cancelled");
    expect(w.inbox("ravi")).toContainEqual(expect.stringContaining("Stop reviewing PR #1"));
  });

  it("merge anyway resets the gate's rounds, so a later failure run is escalated again", async () => {
    const w = await escalationWorld();
    await w.resolve("act_escalate_1", { decision: "answer", payload: { choice: "merge_anyway" } });
    const qa = Object.values(w.runtime.engine.state("gateRuns")).filter((r) => r.gate === "qa");
    expect(qa.every((r) => r.reset === true)).toBe(true);
  });
});
