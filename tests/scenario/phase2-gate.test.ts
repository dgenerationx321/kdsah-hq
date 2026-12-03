import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeScriptInput } from "@kdsah-hq/adapters-agent/testing";
import { runGit } from "@kdsah-hq/adapters-git";
import {
  createHarness,
  createPhase2World,
  type Phase2World,
  type ProjectRuntime,
} from "@kdsah-hq/daemon/testing";

/**
 * P2-16 part 2 — the Phase 2 gate flow with fake agents, in Copilot and Autopilot: the user uploads the
 * sample PRD → HQ hires the lead → spec approval (1) → team + plan for M1 (2) → hiring → the task is built, checked,
 * QA-gated and merged (3) → milestone review (4) → the lead plans M2 (2) → built and merged (3) → review
 * (4). Asserts the kinds, counts, order and approver of every approval. HQ itself starts the lead whenever
 * it has a decision to act on and no session (the fake lead's session ends after each script); the fake
 * lead picks its script from the project's state.
 */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const lead = (steps: FakeScriptInput["steps"]): FakeScriptInput => ({
  version: 1,
  agent: { name: "Leela" },
  steps: [{ hook: "SessionStart" }, ...steps, { mcp: "check_inbox" }, { hook: "Stop" }],
});

const ok = (tool: string, args: Record<string, unknown>) => ({
  mcp_try: { tool, args, expect: "ok" as const },
});

const task = (milestoneId: string, title: string, id: string) => ({
  milestoneId,
  title,
  body: "One small file so the whole loop can be checked end to end by a person.",
  role: "frontend-dev",
  files: [`src/${id}.txt`],
  size: "S",
  acceptance: [`src/${id}.txt exists`],
  implements: ["L1"],
});

const TEAM = {
  reason: "One frontend dev builds the greetings, QA checks every PR before merge.",
  agents: [
    { role: "frontend-dev", cli: "claude", modelTier: "medium", why: "Builds the greetings" },
    { role: "qa", type: "gate", cli: "claude", why: "Tests every PR before merge" },
  ],
  parallelMax: 1,
  estimate: { milestones: 2, tokensByMilestone: ["low", "low"] },
};

const MILESTONES = [
  {
    milestoneId: "M1",
    title: "First greeting",
    goal: "The first greeting file is on the default branch",
    acceptance: ["src/M1-T01.txt exists"],
  },
  {
    milestoneId: "M2",
    title: "Second greeting",
    goal: "The second greeting file is on the default branch",
    acceptance: ["src/M2-T01.txt exists"],
  },
];

/** The lead's script for where the project stands (it is chosen each time the lead starts). */
const leadScript = (runtime: ProjectRuntime): FakeScriptInput => {
  const state = runtime.engine.state.bind(runtime.engine);
  const spec = state("spec").current;
  if (spec === undefined || spec.status === "none" || spec.status === "sent_back") {
    return lead([
      ok("submit_spec", {
        markdown:
          "# Spec — ShopKart (gate run)\n\nInput: PRD only — 01-prd.md\n\nThe gate's fake team builds one greeting file per milestone in place of the PRD's features (L1).\n",
        questions: [{ id: "Q1", question: "Plain text files?", suggestedDefault: "Yes" }],
      }),
    ]);
  }
  if (spec.status === "waiting") return lead([]);
  const review = Object.values(state("milestoneReviews")).find((r) => r.status === "ready");
  if (review !== undefined) {
    return lead([
      ok("submit_milestone_review", {
        milestoneId: review.milestoneId,
        markdown: `# Milestone ${review.milestoneId}: review\n\nWhat was built: the greeting file.\nHow to see it: cat the file on the default branch.\n`,
      }),
    ]);
  }
  const proposing = Object.values(state("teamProposals")).some((p) => p.status === "open");
  const milestones = Object.values(state("milestones"));
  if (milestones.length === 0 && !proposing) {
    return lead([
      ...MILESTONES.map((m) => ok("create_milestone", m)),
      ok("create_task", task("M1", "Add the first greeting", "M1-T01")),
      ok("propose_team", TEAM),
    ]);
  }
  const m2 = state("milestones").M2;
  const m2HasWork =
    Object.values(state("tasks")).some((t) => t.milestoneId === "M2") ||
    Object.values(state("draftTasks")).some((t) => t.milestoneId === "M2");
  if (
    state("milestones").M1?.status === "completed" &&
    m2?.status === "open" &&
    !m2HasWork &&
    !proposing
  ) {
    return lead([
      ok("create_task", task("M2", "Add the second greeting", "M2-T01")),
      ok("propose_team", {
        ...TEAM,
        reason: "Same team for the second milestone; one more greeting.",
      }),
    ]);
  }
  return lead([]);
};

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
    { mcp: "check_inbox" },
    { hook: "Stop" },
  ],
};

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

/** Approves the open item of a kind once it appears (with the passkey). */
const approveNext = async (
  w: Phase2World,
  kind: "spec" | "team" | "merge" | "milestone",
  what: string,
  payload?: unknown,
  waitMs = 90_000,
): Promise<void> => {
  await w.until(() => w.openAction(kind) !== undefined, what, waitMs);
  const item = w.openAction(kind);
  const res = await w.resolve(item?.id ?? "", {
    decision: "approve",
    ...(payload === undefined ? {} : { payload }),
  });
  expect(res.status, `${what}: ${await res.clone().text()}`).toBe(200);
};

const dump = (w: Phase2World): string =>
  JSON.stringify(
    {
      spec: w.runtime.engine.state("spec").current?.status,
      agents: Object.values(w.runtime.engine.state("agents")).map((a) => [a.id, a.role, a.status]),
      milestones: Object.values(w.runtime.engine.state("milestones")).map((m) => [m.id, m.status]),
      reviews: Object.values(w.runtime.engine.state("milestoneReviews")).map((r) => [
        r.milestoneId,
        r.status,
      ]),
      tasks: Object.values(w.runtime.engine.state("tasks")).map((t) => [t.id, t.status]),
      actions: w.actions().map((a) => [a.kind, a.status, a.resolution]),
    },
    null,
    1,
  );

/** The sample PRD the gate uploads (benchmarks/ecommerce, P2-16). */
const SAMPLE_PRD = readFileSync(
  resolve(import.meta.dirname, "../../benchmarks/ecommerce/PRD.md"),
  "utf8",
);

const runFlow = async (mode: "copilot" | "autopilot"): Promise<void> => {
  const w = await createPhase2World(
    h,
    { lead: leadScript, "frontend-dev": DEV, qa: QA },
    mode === "copilot" ? { hireLead: false } : { hireLead: false, mode, maxAgents: 3 },
  );
  try {
    // The user uploads the PRD: HQ hires and starts the lead (ADR 0039).
    expect(
      (await w.upload([{ name: "PRD.md", kind: "markdown", content: SAMPLE_PRD }])).status,
    ).toBe(200);
    // The fake lead's session ends after its script; approving while it is still finishing would hand
    // the decision to a session about to exit (a real CLI would act on it). Wait for the lead to stop.
    await w.until(() => w.openAction("spec") !== undefined, "the spec item", 90_000);
    await w.until(
      () =>
        Object.values(w.runtime.engine.state("agents")).some(
          (a) => a.role === "lead" && a.status === "idle",
        ),
      "the lead to finish its spec session",
      30_000,
    );
    await new Promise((done) => setTimeout(done, 1500));
    await approveNext(w, "spec", "the spec item", { answers: { Q1: "Yes, plain text" } });
    // HQ reaches the lead (its spec session has ended): it is started and plans (ADR 0039).
    await w.until(
      () =>
        w
          .events("message.sent")
          .some(
            (e) => e.toId === "lead" && e.kind === "decision" && e.body.includes("answers-1.md"),
          ),
      "the decision message with the answers file",
      30_000,
    );
    if (mode === "copilot") await approveNext(w, "team", "the team item for M1");
    // The first merge waits on the lead, the team decision, hiring, the build, checks and QA.
    await approveNext(w, "merge", "the merge item for M1-T01", undefined, 150_000);
    await approveNext(w, "milestone", "the review of M1");
    // Approval 4 restarts the lead with the summary; it plans M2 and proposes the team again.
    if (mode === "copilot") await approveNext(w, "team", "the team item for M2");
    await approveNext(w, "merge", "the merge item for M2-T01");
    await approveNext(w, "milestone", "the review of M2");

    // Exactly the four approval points: spec, team + plan, merge, milestone review — in the gate's order.
    const items = w.actions();
    const order = w
      .events("action.resolved")
      .map((e) => items.find((a) => a.id === e.actionId)?.kind)
      .filter((k) => k !== undefined);
    expect(order).toEqual(["spec", "team", "merge", "milestone", "team", "merge", "milestone"]);
    const count = (kind: string) => items.filter((a) => a.kind === kind).length;
    expect([count("spec"), count("team"), count("merge"), count("milestone")]).toEqual([
      1, 2, 2, 2,
    ]);
    expect(items.filter((a) => !["spec", "team", "merge", "milestone"].includes(a.kind))).toEqual(
      [],
    );
    expect(items.every((a) => a.status === "resolved" && a.resolution === "approved")).toBe(true);
    // Who approved: the user everywhere, except the team items under Autopilot (inside its limits).
    const by = new Map(w.events("action.resolved").map((e) => [e.actionId, e.by]));
    for (const item of items) {
      expect(by.get(item.id)).toBe(
        mode === "autopilot" && item.kind === "team" ? "autopilot" : "user",
      );
    }
    const milestones = w.runtime.engine.state("milestones");
    expect([milestones.M1?.status, milestones.M2?.status]).toEqual(["completed", "completed"]);
    for (const id of ["M1-T01", "M2-T01"]) {
      const shown = await runGit(["--git-dir", w.bare, "show", `main:src/${id}.txt`], {
        cwd: w.home.root,
      });
      expect(shown.stdout).toBe(`hello from ${id}
`);
    }
    expect(w.events("tool.used").filter((e) => e.decision === "denied")).toEqual([]);
  } catch (error) {
    console.error(dump(w));
    throw error;
  }
};

describe("Phase 2 gate flow (P2-16 part 2)", () => {
  it(
    "Copilot: upload → spec → team + plan → merge → milestone review → milestone 2 → review",
    { timeout: 420_000 },
    () => runFlow("copilot"),
  );

  it(
    "Autopilot: the same flow; team + plan inside the limits are approved without asking",
    { timeout: 420_000 },
    () => runFlow("autopilot"),
  );
});
