import { afterEach, describe, expect, it } from "vitest";
import { milestoneReadyEvents } from "../actions/milestone.js";
import { createAgentWorld, fixtureEvent, resultJson, resultText } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

/** P2-12: milestone review (approval 4) and the lead's summary (§1.9; ADR 0040). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const REVIEW = {
  milestoneId: "M1",
  markdown:
    "# Milestone M1 — Skeleton: review\n\nWhat was built: the greeting file.\nHow to see it: cat src/hello.txt\n",
};

/** M1 approved with its one task (M1-T01, meera's) in progress; M2 approved with a todo task. */
const reviewWorld = async () => {
  const w = await createAgentWorld(h);
  w.runtime.store.appendMany(
    [
      fixtureEvent("plan.created", {
        milestones: [
          { milestoneId: "M1", title: "Skeleton", position: 0, acceptance: ["The file exists"] },
          { milestoneId: "M2", title: "Next", position: 1, acceptance: ["More works"] },
        ],
      }),
      fixtureEvent("task.status", { taskId: "M1-T01", from: "assigned", to: "in_progress" }),
    ],
    { actor: "hq" },
  );
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) =>
    (await w.mcp(token)).callTool({ name, arguments: args });
  const finish = () =>
    w.runtime.store.appendMany(
      ["checks", "gates", "ready_to_merge", "done"].map((to, i, all) =>
        fixtureEvent("task.status", {
          taskId: "M1-T01",
          from: i === 0 ? "in_progress" : all[i - 1],
          to,
        }),
      ),
      { actor: "hq" },
    );
  const pass = () => {
    const events = milestoneReadyEvents(w.runtime);
    if (events.length > 0) w.runtime.store.appendMany(events, { actor: "hq" });
    return events;
  };
  const item = () =>
    Object.values(w.runtime.engine.state("actions")).find(
      (a) => a.kind === "milestone" && a.status === "open",
    );
  return { ...w, call, finish, pass, item, lead: w.tokens.lead };
};

describe("milestone review (ADR 0040)", () => {
  it("asks the lead once every task is finished; the review becomes approval 4", async () => {
    const w = await reviewWorld();
    expect(w.pass()).toEqual([]);
    expect(resultText(await w.call(w.lead, "submit_milestone_review", REVIEW))).toMatch(
      /still has work to finish, so its review is not due/u,
    );
    w.finish();
    const asked = w.pass();
    expect(asked.map((e) => e.type)).toEqual(["milestone.ready", "message.sent"]);
    expect(w.pass()).toEqual([]); // asked once
    expect(
      resultJson<{ version: number }>(await w.call(w.lead, "submit_milestone_review", REVIEW))
        .version,
    ).toBe(1);
    expect(resultText(await w.call(w.lead, "submit_milestone_review", REVIEW))).toMatch(
      /already waiting/u,
    );
    const item = w.item();
    expect(item?.title).toBe("Review milestone M1: Skeleton");
    expect(item?.body).toContain("How to see it");
    const full = (await (
      await h.api(w.daemon, `/api/projects/${w.project.id}/milestones/M1/review`)
    ).json()) as {
      markdown: string;
    };
    expect(full.markdown).toBe(REVIEW.markdown);

    expect((await w.resolve(item?.id ?? "", { decision: "approve" })).status).toBe(200);
    expect(w.runtime.engine.state("milestones").M1?.status).toBe("completed");
    expect(w.runtime.engine.state("milestoneReviews").M1?.status).toBe("approved");
  });

  it("sends a review back with a comment; the lead sends version 2", async () => {
    const w = await reviewWorld();
    w.finish();
    w.pass();
    await w.call(w.lead, "submit_milestone_review", REVIEW);
    const back = await w.resolve(w.item()?.id ?? "", {
      decision: "deny",
      payload: { comment: "Add how to run the tests" },
    });
    expect(back.status).toBe(200);
    const inbox = Object.values(w.runtime.engine.state("messages"))
      .filter((m) => m.toId === "lead")
      .map((m) => m.body);
    expect(inbox).toContainEqual(expect.stringContaining("Add how to run the tests"));
    expect(
      resultJson<{ version: number }>(await w.call(w.lead, "submit_milestone_review", REVIEW))
        .version,
    ).toBe(2);
  });

  it("only the lead submits a review", async () => {
    const w = await reviewWorld();
    expect(resultText(await w.call(w.tokens.meera, "submit_milestone_review", REVIEW))).toMatch(
      /Your role \(frontend-dev\) may not call submit_milestone_review/u,
    );
  });
});
