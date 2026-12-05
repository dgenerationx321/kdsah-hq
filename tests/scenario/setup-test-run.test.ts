import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@kdsah-hq/adapters-git";
import type { FakeScriptInput } from "@kdsah-hq/adapters-agent/testing";
import { createHarness, createPhase2World, until } from "@kdsah-hq/daemon/testing";

/**
 * The setup test run (§1.17, OQ-32, ADR 0067) through the whole loop with a real daemon and a fake lead
 * in a real process: started before any PRD, HQ hires the lead, the lead adds the line to README.md (and
 * nothing else — a write elsewhere is refused), HQ opens the PR, checks pass, the user merges with the
 * passkey, the line is on the default branch.
 */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const LINE = "Built with KDSah-HQ.";

const LEAD: FakeScriptInput = {
  version: 1,
  agent: { name: "Lead" },
  steps: [
    { hook: "SessionStart" },
    { mcp: "get_my_task" },
    { hook: "UserPromptSubmit" },
    // The lead writes only README.md, and only for this task (OQ-32).
    { try_tool: { name: "Write", input: { file_path: "src/app.ts" }, expect: "deny" } },
    { try_tool: { name: "Write", input: { file_path: "README.md" }, expect: "allow" } },
    { git: "branch" },
    { write: { path: "README.md", content: `# Test project\n${LINE}\n` } },
    { git: "commit" },
    { git: "push" },
    { open_pr: { title: "[${task.id}] ${task.title}", body: "The setup test run" } },
    { hook: "Stop" },
    { wait_for: { pr_state: "merged", timeoutMs: 120_000 } },
    { mcp: "check_inbox" },
    { hook: "Stop" },
  ],
};

describe("setup test run", () => {
  it("before any PRD: the lead adds the line through a PR the user merges with the passkey", async () => {
    const w = await createPhase2World(h, { lead: LEAD }, { hireLead: false });
    // The lead needs an AI account to work with (the start checks it).
    await h.api(w.daemon, "/api/accounts", {
      body: { provider: "anthropic", kind: "subscription", label: "Claude" },
    });
    const res = await h.api(w.daemon, `/api/projects/${w.projectId}/setup/test-run`, {
      body: { line: LINE },
    });
    expect(res.status).toBe(201);
    const { taskId } = (await res.json()) as { taskId: string };
    expect(taskId).toBe("M0-T01");

    // A second one while it runs is refused.
    const again = await h.api(w.daemon, `/api/projects/${w.projectId}/setup/test-run`, {
      body: { line: LINE },
    });
    expect(again.status).toBe(409);

    // HQ hires the lead for it (no PRD), the lead opens the PR, checks pass: the merge item.
    await until(() => w.openAction("merge") !== undefined, "the test run's merge item", 120_000);
    const item = w.openAction("merge");
    expect(item?.taskId).toBe(taskId);
    expect((await w.resolve(item?.id ?? "", { decision: "approve" })).status).toBe(200);
    await until(
      () => w.runtime.engine.state("tasks")[taskId]?.status === "done",
      "the test run to be done",
      120_000,
    );

    const readme = await runGit(["show", "main:README.md"], { cwd: w.bare });
    expect(readme.stdout).toContain(LINE);
    // The lead wrote nothing else: the PreToolUse guard kept it to the task's one file.
    const denied = w
      .events("tool.used")
      .filter((e) => e.decision === "denied" && e.rule === "file-scope");
    expect(denied).toHaveLength(1);
    // No plan, no spec: the test run is not a plan task.
    expect(w.events("plan.created")).toHaveLength(0);
    expect(w.runtime.engine.state("spec").current?.inputs.length ?? 0).toBe(0);
  }, 300_000);

  it("is refused once the PRD is given (the lead is on the spec)", async () => {
    const w = await createPhase2World(h, { lead: LEAD }, { hireLead: false });
    await w.upload([{ name: "prd.md", kind: "markdown", content: "# Shop\nSell things." }]);
    const res = await h.api(w.daemon, `/api/projects/${w.projectId}/setup/test-run`, {
      body: { line: LINE },
    });
    expect(res.status).toBe(409);
  }, 120_000);
});
