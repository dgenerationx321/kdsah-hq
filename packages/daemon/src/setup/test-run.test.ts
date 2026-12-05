import { afterEach, describe, expect, it } from "vitest";
import type { RegisterProjectResult, TasksState } from "@kdsah-hq/shared";
import { addPasskey } from "../testing/approvals-kit.js";
import { createHarness } from "../testing/harness.js";
import { openTestRun, testRunEvents } from "./test-run.js";

/** The setup test run's task and its start conditions (§1.17, OQ-32, ADR 0067). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

describe("testRunEvents", () => {
  it("one task for the lead, README.md only, the line in its body, and a message to the lead", () => {
    const events = testRunEvents({}, "Built with KDSah-HQ.");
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

  it("refuses a second while one is open, and numbers the next after it is done", () => {
    const row = (status: string) =>
      ({
        "M0-T01": {
          id: "M0-T01",
          origin: "setup-test-run",
          status,
          createdAt: "2026-12-05T10:00:00.000Z",
        },
      }) as unknown as TasksState;
    expect(openTestRun(row("in_review"))?.id).toBe("M0-T01");
    expect(() => testRunEvents(row("in_review"), "x")).toThrow(/already under way/u);
    expect(testRunEvents(row("done"), "x")[0]).toMatchObject({ taskId: "M0-T02" });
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
    expect((await start("Built with KDSah-HQ.")).body.message).toContain("where agents run");
    await h.api(daemon, "/api/settings", { method: "PUT", body: { sandboxMode: "lite" } });
    const noAgents = await start("Built with KDSah-HQ.");
    expect(noAgents.status).toBe(409);
    expect(noAgents.body.message).toContain("no agents");
    // Nothing was recorded by any refusal.
    expect(openTestRun(daemon.registry.runtime(id).engine.state("tasks"))).toBeUndefined();
  });
});
