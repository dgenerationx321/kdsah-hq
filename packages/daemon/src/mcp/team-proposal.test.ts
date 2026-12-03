import { afterEach, describe, expect, it } from "vitest";
import { createAgentWorld, resultJson, resultText } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

/** P2-08: `propose_team` → approval 2 → approve, edit or send back (§1.9; ADR 0035). */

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

const TASK = {
  milestoneId: "M2",
  title: "Add the cart page",
  body: "A page that lists the cart lines with quantity edit, so shoppers can review.",
  role: "frontend-dev",
  files: ["web/cart/**"],
  size: "S",
  acceptance: ["Cart lines show with their quantity"],
};

const PROPOSAL = {
  reason: "Cart first: one frontend dev builds it and a reviewer checks every PR.",
  agents: [
    { role: "frontend-dev", cli: "claude", modelTier: "medium", why: "Builds the cart pages" },
    { role: "reviewer", type: "gate", cli: "claude", why: "Reviews every PR" },
  ],
  parallelMax: 1,
  estimate: { milestones: 2, tokensByMilestone: ["low", "medium"] },
};

const teamWorld = async () => {
  const w = await createAgentWorld(h, { machineMax: 8 });
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) =>
    (await w.mcp(token)).callTool({ name, arguments: args });
  await call(w.tokens.lead, "create_milestone", MILESTONE);
  await call(w.tokens.lead, "create_task", TASK);
  const teamItem = () =>
    Object.values(w.runtime.engine.state("actions")).find(
      (a) => a.kind === "team" && a.status === "open",
    );
  const leadInbox = () =>
    Object.values(w.runtime.engine.state("messages")).filter((m) => m.toId === "lead");
  return { ...w, call, lead: w.tokens.lead, teamItem, leadInbox };
};

describe("team proposal (ADR 0035)", () => {
  it("opens the team item with the plan, freezes the draft, and approval creates the plan", async () => {
    const w = await teamWorld();
    const proposed = resultJson<{ recorded: string }>(
      await w.call(w.lead, "propose_team", PROPOSAL),
    );
    expect(proposed.recorded).toBe("proposed");
    const item = w.teamItem();
    expect(item?.title).toBe("Approve the team and the plan");
    expect(item?.body).toContain("M2-T01 Add the cart page (frontend-dev, S)");

    // The user approves exactly what they saw: the draft cannot change meanwhile.
    expect(
      resultText(await w.call(w.lead, "create_task", { ...TASK, files: ["web/x/**"] })),
    ).toMatch(/The plan is waiting for the user's approval/u);
    expect(resultText(await w.call(w.lead, "propose_team", PROPOSAL))).toMatch(
      /A team proposal is already waiting/u,
    );

    const res = await w.resolve(item?.id ?? "", { decision: "approve" });
    expect(res.status).toBe(200);
    const state = w.runtime.engine;
    expect(state.state("milestones").M2?.status).toBe("open");
    expect(state.state("tasks")["M2-T01"]?.status).toBe("todo");
    expect(state.state("draftTasks")).toEqual({});
    const proposal = Object.values(state.state("teamProposals"))[0];
    expect(proposal?.status).toBe("approved");
    expect(w.leadInbox().map((m) => m.body)).toContainEqual(
      expect.stringContaining("The user approved the team and the plan (1 tasks)"),
    );
  });

  it("approves with edits; refuses an edit that drops a needed role", async () => {
    const w = await teamWorld();
    await w.call(w.lead, "propose_team", PROPOSAL);
    const id = w.teamItem()?.id ?? "";
    const bad = await w.resolve(id, {
      decision: "edit",
      payload: { agents: [{ role: "reviewer", count: 1, cli: "claude" }] },
    });
    expect(bad.status).toBe(409);
    expect(((await bad.json()) as { message: string }).message).toMatch(
      /The edited team breaks a rule: The plan has frontend-dev tasks/u,
    );
    const good = await w.resolve(id, {
      decision: "edit",
      payload: {
        agents: [{ role: "frontend-dev", count: 2, cli: "codex", names: ["Meera", "Asha"] }],
      },
    });
    expect(good.status).toBe(200);
    const approved = Object.values(w.runtime.engine.state("actions")).find((a) => a.id === id);
    expect(approved?.resolution).toBe("edited");
  });

  it("sends back with a comment; the lead can change the plan and propose again", async () => {
    const w = await teamWorld();
    await w.call(w.lead, "propose_team", PROPOSAL);
    const id = w.teamItem()?.id ?? "";
    const missing = await w.resolve(id, { decision: "deny" });
    expect(missing.status).toBe(400);
    const back = await w.resolve(id, { decision: "deny", payload: { comment: "Add a QA gate" } });
    expect(back.status).toBe(200);
    expect(w.leadInbox().map((m) => m.body)).toContainEqual(
      expect.stringContaining("The user sent the team and plan back: Add a QA gate"),
    );
    expect(w.runtime.engine.state("tasks")["M2-T01"]).toBeUndefined();
    // Unfrozen: the lead revises and proposes again.
    expect(
      resultJson<{ recorded: string }>(
        await w.call(w.lead, "update_task", {
          taskId: "M2-T01",
          reason: "QA asked for clearer acceptance",
          acceptance: ["Cart lines show with their quantity and total"],
        }),
      ).recorded,
    ).toBe("revised");
    const again = resultJson<{ recorded: string }>(
      await w.call(w.lead, "propose_team", {
        ...PROPOSAL,
        agents: [
          ...PROPOSAL.agents,
          { role: "qa", type: "gate", cli: "claude", why: "Tests on every PR" },
        ],
      }),
    );
    expect(again.recorded).toBe("proposed");
  });

  it("refuses a proposal while the plan has problems; only the lead proposes", async () => {
    const w = await teamWorld();
    await w.call(w.lead, "create_task", { ...TASK, title: "Add the cart badge", size: "L" });
    expect(resultText(await w.call(w.lead, "propose_team", PROPOSAL))).toMatch(
      /The plan still has problems: .*Task M2-T02 has size L; split it or add a reason/u,
    );
    expect(resultText(await w.call(w.tokens.meera, "propose_team", PROPOSAL))).toMatch(
      /Your role \(frontend-dev\) may not call propose_team/u,
    );
  });
});
