import { afterEach, describe, expect, it } from "vitest";
import type { GitProvider, PR } from "@kdsah-hq/shared";
import type { ProviderFactory } from "../git/providers.js";
import { createAgentWorld, resultJson, resultText } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";
import { prTitle } from "./tools/pr.js";

/** `open_pr` (ADR 0066): HQ opens the PR for the caller's own task, from its branch, once. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const BRANCH = "meera/M1-T01-add-greeting";

/** A provider that records what HQ asked it to open. */
const recording = () => {
  const prs: PR[] = [];
  const provider = {
    kind: "github",
    listPullRequests: () => Promise.resolve([...prs]),
    createPullRequest: (input: { branch: string; title: string; body: string }) => {
      const pr: PR = {
        number: prs.length + 1,
        branch: input.branch,
        title: input.title,
        body: input.body,
        state: "open",
        headSha: "a".repeat(40),
        updatedAt: "2026-12-05T10:00:00.000Z",
        url: `https://github.com/acme/app/pull/${String(prs.length + 1)}`,
      };
      prs.push(pr);
      return Promise.resolve(pr);
    },
  } as unknown as GitProvider;
  const providers: ProviderFactory = {
    forProject: () => provider,
    createRepository: () => Promise.reject(new Error("not in this test")),
  };
  return { prs, providers };
};

describe("open_pr", () => {
  it("opens the PR for the caller's task once it is working on it, with the task id in front, once", async () => {
    const { prs, providers } = recording();
    const w = await createAgentWorld(h, { providers });
    const meera = await w.mcp(w.tokens.meera);
    const args = { taskId: "M1-T01", title: "Add greeting file", body: "Adds src/hello.txt" };

    // Assigned but not started: not yet.
    const early = await meera.callTool({ name: "open_pr", arguments: args });
    expect(early.isError).toBe(true);
    expect(prs).toHaveLength(0);

    await meera.callTool({ name: "get_my_task", arguments: {} });
    const opened = await meera.callTool({ name: "open_pr", arguments: args });
    expect(resultJson<{ number: number; existed: boolean }>(opened)).toMatchObject({
      number: 1,
      existed: false,
    });
    expect(prs[0]).toMatchObject({
      branch: BRANCH,
      title: "[M1-T01] Add greeting file",
      body: "Adds src/hello.txt\n\nHQ-Task: M1-T01",
    });

    // Again (a resumed agent): the same PR, nothing new.
    const again = await meera.callTool({ name: "open_pr", arguments: args });
    expect(resultJson<{ existed: boolean }>(again).existed).toBe(true);
    expect(prs).toHaveLength(1);
  });

  it("refuses another agent's task, and the lead (it never opens PRs)", async () => {
    const { prs, providers } = recording();
    const w = await createAgentWorld(h, { providers });
    const ravi = await w.mcp(w.tokens.ravi);
    const theirs = await ravi.callTool({
      name: "open_pr",
      arguments: { taskId: "M1-T01", title: "Add greeting file" },
    });
    expect(theirs.isError).toBe(true);
    expect(resultText(theirs)).toContain("not the task you are working on");
    const lead = await w.mcp(w.tokens.lead);
    const asLead = await lead.callTool({
      name: "open_pr",
      arguments: { taskId: "M1-T01", title: "Add greeting file" },
    });
    expect(asLead.isError).toBe(true);
    expect(prs).toHaveLength(0);
  });

  it("puts the task id in front once, whatever the agent wrote", () => {
    expect(prTitle("M1-T01", "Add greeting file")).toBe("[M1-T01] Add greeting file");
    expect(prTitle("M1-T01", "[M1-T01] Add greeting file")).toBe("[M1-T01] Add greeting file");
    // Another task's id is replaced: HQ links the PR by its title (§1.11).
    expect(prTitle("M1-T01", "[M2-T09] Add greeting file")).toBe("[M1-T01] Add greeting file");
  });
});
