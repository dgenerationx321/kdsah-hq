import { afterEach, describe, expect, it } from "vitest";
import { createAgentWorld, resultJson, resultText } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

/** P2-07: the planner tools over real Team MCP (§1.8, ADR 0025, 0034). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const MILESTONE = {
  milestoneId: "M2",
  title: "Cart and checkout",
  goal: "A shopper can fill a cart and pay for it",
  acceptance: ["An order is stored after payment"],
};

const task = (over: Record<string, unknown> = {}) => ({
  milestoneId: "M2",
  title: "Add the cart page",
  body: "A page that lists the cart lines with quantity edit, so shoppers can review.",
  role: "frontend-dev",
  files: ["web/cart/**"],
  size: "S",
  acceptance: ["Cart lines show with their quantity"],
  ...over,
});

interface Reply {
  taskId?: string;
  recorded: string;
  problems: string[];
}

const plannerWorld = async () => {
  const w = await createAgentWorld(h);
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) =>
    (await w.mcp(token)).callTool({ name, arguments: args });
  return { ...w, call, lead: w.tokens.lead };
};

describe("planner tools (ADR 0025)", () => {
  it("drafts milestones and tasks, numbers them, and reports what still blocks the plan", async () => {
    const w = await plannerWorld();
    const m = resultJson<Reply>(await w.call(w.lead, "create_milestone", MILESTONE));
    expect(m).toMatchObject({ recorded: "drafted" });
    expect(m.problems).toEqual([
      "Milestone M2 has no tasks; add its tasks before proposing the team",
    ]);

    const first = resultJson<Reply>(await w.call(w.lead, "create_task", task()));
    expect(first).toMatchObject({ taskId: "M2-T01", recorded: "drafted", problems: [] });
    const second = resultJson<Reply>(
      await w.call(w.lead, "create_task", task({ title: "Add the cart API", role: "backend-dev" })),
    );
    expect(second.taskId).toBe("M2-T02");
    expect(second.problems).toEqual([
      "Tasks M2-T01 and M2-T02 can run at the same time but both change web/cart/**; add a need between them, or list the path in both tasks' shared",
    ]);

    const fixed = resultJson<Reply>(
      await w.call(w.lead, "update_task", {
        taskId: "M2-T02",
        reason: "The API lives in its own folder",
        files: ["api/cart/**"],
      }),
    );
    expect(fixed).toMatchObject({ taskId: "M2-T02", recorded: "revised", problems: [] });

    // The lead sees its draft; a worker sees only the approved plan.
    const plan = resultJson<{
      draft: { tasks: { taskId: string; body?: string }[]; problems: string[] };
    }>(await w.call(w.lead, "read_plan"));
    expect(plan.draft.tasks.map((t) => t.taskId)).toEqual(["M2-T01", "M2-T02"]);
    expect(plan.draft.problems).toEqual([]);
    // The lead reads back everything it may revise.
    expect(plan.draft.tasks[0]).toMatchObject({
      body: task().body,
      acceptance: task().acceptance,
    });
    const one = resultJson<{ draft: { milestones: { milestoneId: string }[] } }>(
      await w.call(w.lead, "read_plan", { milestoneId: "M2" }),
    );
    expect(one.draft.milestones.map((x) => x.milestoneId)).toEqual(["M2"]);
    expect(
      resultJson<Record<string, unknown>>(await w.call(w.tokens.meera, "read_plan")),
    ).not.toHaveProperty("draft");
    expect(resultText(await w.call(w.tokens.meera, "read_plan", { milestoneId: "M2" }))).toMatch(
      /Milestone M2 does not exist/u,
    );
  });

  it("never reuses a removed task's id", async () => {
    const w = await plannerWorld();
    await w.call(w.lead, "create_milestone", MILESTONE);
    await w.call(w.lead, "create_task", task());
    const removed = resultJson<Reply>(
      await w.call(w.lead, "update_task", { taskId: "M2-T01", reason: "Not needed", remove: true }),
    );
    expect(removed.recorded).toBe("removed");
    expect(resultJson<Reply>(await w.call(w.lead, "create_task", task())).taskId).toBe("M2-T02");
    expect(w.runtime.engine.state("draftTasks")["M2-T01"]).toBeUndefined();
  });

  it("refuses with a plain reason, and records nothing", async () => {
    const w = await plannerWorld();
    const before = w.runtime.engine.state("draftTasks");
    expect(resultText(await w.call(w.lead, "create_task", task()))).toBe(
      "Milestone M2 is not in the plan\nFix: Create the milestone with create_milestone first.",
    );
    expect(
      resultText(
        await w.call(w.lead, "update_task", { taskId: "M1-T01", reason: "Change it", size: "M" }),
      ),
    ).toMatch(/Task M1-T01 has started \(assigned\); only tasks that have not started can change/u);
    // Rules across fields are refused as plain sentences too.
    expect(
      resultText(await w.call(w.lead, "update_task", { taskId: "M1-T01", reason: "Nothing" })),
    ).toMatch(/update_task input is not valid: remove must be true with no other field/u);
    expect(
      resultText(await w.call(w.lead, "create_milestone", { milestoneId: "M3", title: "Extra" })),
    ).toMatch(/create_milestone input is not valid: goal is required; acceptance is required/u);
    expect(w.runtime.engine.state("draftTasks")).toEqual(before);
  });

  it("drafts a change to an approved todo task for the plan-change approval (ADR 0036)", async () => {
    const w = await plannerWorld();
    w.runtime.store.append(
      {
        type: "task.created",
        ...task({ milestoneId: "M1", files: ["src/other.ts"] }),
        taskId: "M1-T02",
        milestoneId: "M1",
        needs: [],
        shared: [],
      } as never,
      { actor: "hq" },
    );
    const reply = resultJson<Reply>(
      await w.call(w.lead, "update_task", {
        taskId: "M1-T02",
        reason: "Bigger than planned",
        size: "M",
      }),
    );
    expect(reply).toMatchObject({ taskId: "M1-T02", recorded: "revised" });
    const plan = resultJson<{ draft: { changes: unknown[] } }>(await w.call(w.lead, "read_plan"));
    expect(plan.draft.changes).toEqual([
      { taskId: "M1-T02", changes: { size: "M" }, reason: "Bigger than planned" },
    ]);
    // Unchanged until the user approves the plan change.
    expect(w.runtime.engine.state("tasks")["M1-T02"]?.size).toBe("S");
  });

  it("removes an empty draft milestone only", async () => {
    const w = await plannerWorld();
    await w.call(w.lead, "create_milestone", MILESTONE);
    await w.call(w.lead, "create_task", task());
    const remove = { milestoneId: "M2", remove: true, reason: "Merged into M1" };
    expect(resultText(await w.call(w.lead, "create_milestone", remove))).toMatch(
      /Milestone M2 still has draft tasks \(M2-T01\)/u,
    );
    await w.call(w.lead, "update_task", { taskId: "M2-T01", reason: "Merged", remove: true });
    expect(resultJson<Reply>(await w.call(w.lead, "create_milestone", remove)).recorded).toBe(
      "removed",
    );
    expect(w.runtime.engine.state("draftMilestones")).toEqual({});
  });

  it("orders approved tasks that have not started; only the lead may plan", async () => {
    const w = await plannerWorld();
    w.runtime.store.append(
      {
        type: "task.created",
        ...task({ milestoneId: "M1", files: ["src/other.ts"] }),
        taskId: "M1-T02",
        milestoneId: "M1",
        needs: [],
        shared: [],
      } as never,
      { actor: "hq" },
    );
    expect(
      resultJson<{ recorded: string }>(
        await w.call(w.lead, "set_priority", { taskIds: ["M1-T02"] }),
      ),
    ).toMatchObject({ recorded: "prioritized" });
    expect(w.runtime.engine.state("priorities")["M1-T02"]?.rank).toBe(0);
    expect(resultText(await w.call(w.lead, "set_priority", { taskIds: ["M1-T01"] }))).toMatch(
      /Task M1-T01 is assigned; only tasks that have not started \(todo\) are ordered/u,
    );
    expect(resultText(await w.call(w.tokens.ravi, "create_task", task()))).toMatch(
      /Your role \(backend-dev\) may not call create_task/u,
    );
    expect(
      resultText(await w.call(w.tokens.ravi, "set_priority", { taskIds: ["M1-T01"] })),
    ).toMatch(/Your role \(backend-dev\) may not call set_priority/u);
  });
});
