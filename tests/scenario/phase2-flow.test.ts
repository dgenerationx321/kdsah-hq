import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@kdsah-hq/adapters-git";
import type { FakeScriptInput } from "@kdsah-hq/adapters-agent/testing";
import { createHarness, createPhase2World, type Phase2World } from "@kdsah-hq/daemon/testing";

/**
 * P2-16 (the part that does not wait for OQ-18/OQ-19): the lead plans and proposes the team, the user
 * approves team + plan (Copilot) or Autopilot does, HQ hires the team, and every task is built inside its
 * declared files (HQ's guard allows every write), passes the checks stage (pass-through here) and the QA
 * gate, and is merged with one merge approval each. Spec approval (P2-06) and milestone review
 * (P2-12) join this scenario once their questions are answered.
 */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const task = (title: string, file: string) => ({
  milestoneId: "M1",
  title,
  body: "One small file so the whole loop can be checked end to end by a person.",
  role: "frontend-dev",
  files: [file],
  size: "S",
  acceptance: [`${file} exists`],
});

/** The lead: one milestone, two independent tasks, a frontend dev and a QA gate. */
const LEAD: FakeScriptInput = {
  version: 1,
  agent: { name: "Leela" },
  steps: [
    { hook: "SessionStart" },
    {
      mcp_try: {
        tool: "create_milestone",
        args: {
          milestoneId: "M1",
          title: "Walking skeleton",
          goal: "Two greeting files merged through the whole HQ loop",
          acceptance: ["Both files are on the default branch"],
        },
        expect: "ok",
      },
    },
    {
      mcp_try: {
        tool: "create_task",
        args: task("Add the first greeting", "src/M1-T01.txt"),
        expect: "ok",
      },
    },
    {
      mcp_try: {
        tool: "create_task",
        args: task("Add the second greeting", "src/M1-T02.txt"),
        expect: "ok",
      },
    },
    {
      mcp_try: {
        tool: "propose_team",
        args: {
          reason: "Two small frontend tasks: one dev builds them, QA checks every PR.",
          agents: [
            {
              role: "frontend-dev",
              cli: "claude",
              modelTier: "medium",
              why: "Builds both greetings",
            },
            { role: "qa", type: "gate", cli: "claude", why: "Tests every PR before merge" },
          ],
          parallelMax: 1,
          estimate: { milestones: 1, tokensByMilestone: ["low"] },
        },
        expect: "ok",
      },
    },
    { hook: "Stop" },
  ],
};

/** A dev: builds whatever task it was given, opens the PR, hands off, waits for the merge. */
const DEV: FakeScriptInput = {
  version: 1,
  agent: { name: "Dev" },
  steps: [
    { hook: "SessionStart" },
    { mcp: "get_my_task" },
    { hook: "UserPromptSubmit" },
    { git: "branch" },
    { write: { path: "src/${task.id}.txt", content: "hello from ${task.id}\n" } },
    { git: "commit" },
    { git: "push" },
    { open_pr: { title: "[${task.id}] ${task.title}", body: "Adds the greeting" } },
    {
      mcp: "write_handoff",
      args: { taskId: "${task.id}", summary: "Adds the greeting", howToTest: ["cat the file"] },
    },
    { hook: "Stop" },
    { wait_for: { pr_state: "merged", timeoutMs: 120_000 } },
    // Read what HQ sent meanwhile (the merge notice), then stop: idle for the next task.
    { mcp: "check_inbox" },
    { hook: "Stop" },
  ],
};

/** The QA gate: passes the PR it was asked to review. */
const QA: FakeScriptInput = {
  version: 1,
  agent: { name: "Quinn" },
  steps: [
    { hook: "SessionStart" },
    { mcp: "get_my_task" },
    {
      mcp: "submit_gate_report",
      args: { prNumber: "${review.prNumber}", verdict: "pass", findings: [] },
    },
    { mcp: "check_inbox" },
    { hook: "Stop" },
  ],
};

const SCRIPTS = { lead: LEAD, "frontend-dev": DEV, qa: QA };

/** What the world looks like, for a failing run. */
const dump = (w: Phase2World): string =>
  JSON.stringify(
    {
      agents: Object.values(w.runtime.engine.state("agents")).map((a) => [
        a.id,
        a.role,
        a.status,
        a.reason,
      ]),
      tasks: Object.values(w.runtime.engine.state("tasks")).map((t) => [
        t.id,
        t.status,
        t.assignee,
      ]),
      drafts: Object.keys(w.runtime.engine.state("draftTasks")),
      actions: w.actions().map((a) => [a.kind, a.status, a.resolution, a.title]),
      gateRuns: Object.values(w.runtime.engine.state("gateRuns")).map((r) => [
        r.gate,
        r.status,
        r.agentId,
      ]),
    },
    null,
    1,
  );

/** Approves each merge item as it opens, until both tasks are done. */
const mergeAll = async (w: Phase2World): Promise<void> => {
  const tasks = () => Object.values(w.runtime.engine.state("tasks"));
  await w.until(
    async () => {
      const item = w.openAction("merge");
      if (item !== undefined)
        expect((await w.resolve(item.id, { decision: "approve" })).status).toBe(200);
      return tasks().length === 2 && tasks().every((t) => t.status === "done");
    },
    "both tasks merged",
    150_000,
  );
};

/** What every run must show once both tasks are merged. */
const assertBuilt = async (w: Phase2World): Promise<void> => {
  // Every write was inside the task's files: HQ's guard denied nothing.
  expect(w.events("tool.used").filter((e) => e.decision === "denied")).toEqual([]);
  // Both files are on the default branch.
  for (const id of ["M1-T01", "M1-T02"]) {
    const shown = await runGit(["--git-dir", w.bare, "show", `main:src/${id}.txt`], {
      cwd: w.home.root,
    });
    expect(shown.stdout).toBe(`hello from ${id}\n`);
  }
  // One merge item per task, each for its own PR, each approved by the user.
  const merges = w.actions("merge");
  expect(merges.map((a) => a.taskId).sort()).toEqual(["M1-T01", "M1-T02"]);
  expect(new Set(merges.map((a) => a.prNumber)).size).toBe(2);
  expect(merges.map((a) => a.resolution)).toEqual(["approved", "approved"]);
  // Only team and merge items: no question, access or escalation along the way.
  expect(w.actions().filter((a) => a.kind !== "team" && a.kind !== "merge")).toEqual([]);
  const hired = Object.values(w.runtime.engine.state("agents"))
    .map((a) => a.role)
    .sort();
  expect(hired).toEqual(["frontend-dev", "lead", "qa"]);
  expect(w.events("gate.passed").filter((e) => e.gate === "qa")).toHaveLength(2);
};

/** Runs a scenario body, printing the world's state if it fails. */
const withDump = async (w: Phase2World, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
  } catch (error) {
    console.error(dump(w));
    throw error;
  }
};

describe("Phase 2 flow (P2-16)", () => {
  it(
    "Copilot: the user approves team + plan once, then each merge",
    { timeout: 240_000 },
    async () => {
      const w = await createPhase2World(h, SCRIPTS);
      await withDump(w, async () => {
        await w.startLead();
        await w.until(() => w.openAction("team") !== undefined, "the team item", 60_000);
        const team = w.openAction("team");
        expect(team?.body).toContain("M1-T01 Add the first greeting");
        expect((await w.resolve(team?.id ?? "", { decision: "approve" })).status).toBe(200);
        await mergeAll(w);
        await assertBuilt(w);
        expect(w.actions("team").map((a) => a.resolution)).toEqual(["approved"]);
        expect(w.events("action.resolved").find((e) => e.actionId === team?.id)?.by).toBe("user");
      });
    },
  );

  it(
    "Autopilot: team + plan inside the limits are approved without asking; merges still wait",
    { timeout: 240_000 },
    async () => {
      const w = await createPhase2World(h, SCRIPTS, { mode: "autopilot", maxAgents: 3 });
      await withDump(w, async () => {
        await w.startLead();
        await w.until(
          () => w.actions("team").some((a) => a.status === "resolved"),
          "Autopilot to approve the team",
          60_000,
        );
        const team = w.actions("team");
        expect(team.map((a) => a.resolution)).toEqual(["approved"]);
        expect(w.events("action.resolved").find((e) => e.actionId === team[0]?.id)?.by).toBe(
          "autopilot",
        );
        await mergeAll(w);
        await assertBuilt(w);
      });
    },
  );

  it(
    "Autopilot outside its limits waits for the user, as Copilot does",
    { timeout: 120_000 },
    async () => {
      // Three agents with the lead, but the user allows two: the team item stays open.
      const w = await createPhase2World(h, SCRIPTS, { mode: "autopilot", maxAgents: 2 });
      await withDump(w, async () => {
        await w.startLead();
        await w.until(() => w.openAction("team") !== undefined, "the team item", 60_000);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect(w.openAction("team")?.status).toBe("open");
        expect(w.events("team.approved")).toEqual([]);
        expect(Object.keys(w.runtime.engine.state("agents"))).toEqual(["leela"]);
      });
    },
  );
});
