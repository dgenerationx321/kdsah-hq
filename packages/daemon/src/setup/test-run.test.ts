import { afterEach, describe, expect, it } from "vitest";
import type {
  ActionsState,
  RegisterProjectResult,
  TaskNumbersState,
  TaskStatus,
  TasksState,
} from "@kdsah-hq/shared";
import { addPasskey } from "../testing/approvals-kit.js";
import { createHarness } from "../testing/harness.js";
import { cancelTestRunEvents, openTestRun, testRunEvents } from "./test-run.js";

/** The setup test run's task and its start conditions (§1.17, OQ-32, ADR 0067). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

describe("testRunEvents", () => {
  it("one task for the lead, README.md only, the line in its body, and a message to the lead", () => {
    const events = testRunEvents({}, {}, "Built with KDSah-HQ.");
    expect(events[0]).toMatchObject({
      type: "task.created",
      taskId: "M0-T01",
      milestoneId: "M0",
      role: "lead",
      origin: "setup-test-run",
      files: ["README.md"],
      size: "S",
    });
    expect(events[0]?.type === "task.created" ? events[0].body : "").toContain(
      "Built with KDSah-HQ.",
    );
    expect(events[1]).toMatchObject({ type: "message.sent", toId: "lead", fromId: "hq" });
  });

  it("a test run whose revert is pending is not open (the lead is not sent back to it)", () => {
    const tasks = {
      "M0-T01": {
        id: "M0-T01",
        origin: "setup-test-run",
        status: "todo",
        revertPr: 9,
        createdAt: "2026-12-05T10:00:00.000Z",
      },
    } as unknown as TasksState;
    expect(openTestRun(tasks)).toBeUndefined();
  });

  it("refuses a second while one is open, and numbers the next after it is done", () => {
    const row = (status: TaskStatus) =>
      ({
        "M0-T01": {
          id: "M0-T01",
          origin: "setup-test-run",
          status,
          createdAt: "2026-12-05T10:00:00.000Z",
        },
      }) as unknown as TasksState;
    const numbers = { M0: { milestoneId: "M0", highest: 1 } } as unknown as TaskNumbersState;
    expect(openTestRun(row("ready_to_merge"))?.id).toBe("M0-T01");
    expect(() => testRunEvents(row("ready_to_merge"), numbers, "x")).toThrow(/already under way/u);
    expect(testRunEvents(row("done"), numbers, "x")[0]).toMatchObject({ taskId: "M0-T02" });
  });
});

describe("POST /api/projects/:id/setup/test-run", () => {
  it("needs a passkey, a sandbox choice and a project HQ runs agents for, and one plain line", async () => {
    const daemon = await h.daemon(h.home());
    const reg = await h.api(daemon, "/api/projects", { body: { path: await h.repo("shop") } });
    const id = ((await reg.json()) as RegisterProjectResult).project.id;
    const start = async (line: string) => {
      const res = await h.api(daemon, `/api/projects/${id}/setup/test-run`, { body: { line } });
      return { status: res.status, body: (await res.json()) as { message?: string } };
    };
    expect((await start("two\nlines")).status).toBe(400);
    expect((await start("Built with KDSah-HQ.")).body.message).toContain("passkey");
    await addPasskey(h, daemon);
    expect((await start("Built with KDSah-HQ.")).body.message).toContain("AI account");
    await h.api(daemon, "/api/accounts", {
      body: { provider: "anthropic", kind: "subscription", label: "Claude" },
    });
    expect((await start("Built with KDSah-HQ.")).body.message).toContain("where agents run");
    await h.api(daemon, "/api/settings", { method: "PUT", body: { sandboxMode: "lite" } });
    const noAgents = await start("Built with KDSah-HQ.");
    expect(noAgents.status).toBe(409);
    expect(noAgents.body.message).toContain("no agents");
    // Nothing was recorded by any refusal.
    expect(openTestRun(daemon.registry.runtime(id).engine.state("tasks"))).toBeUndefined();
  });
});

describe("cancelTestRunEvents (OQ-33)", () => {
  it("cancels the open test run, closes its merge item and tells the lead; nothing to cancel otherwise", () => {
    const tasks = {
      "M0-T01": {
        id: "M0-T01",
        origin: "setup-test-run",
        status: "ready_to_merge",
        createdAt: "2026-12-05T10:00:00.000Z",
      },
    } as unknown as TasksState;
    const actions = {
      act_merge9: { id: "act_merge9", kind: "merge", status: "open", taskId: "M0-T01" },
      act_other: { id: "act_other", kind: "merge", status: "open", taskId: "M1-T01" },
    } as unknown as ActionsState;
    const events = cancelTestRunEvents(tasks, actions);
    expect(events).toEqual([
      { type: "action.resolved", actionId: "act_merge9", resolution: "denied", by: "user" },
      { type: "task.status", taskId: "M0-T01", from: "ready_to_merge", to: "cancelled" },
      expect.objectContaining({ type: "message.sent", toId: "lead" }),
    ]);
    expect(() => cancelTestRunEvents({}, {})).toThrow(/No test run/u);
  });
});
