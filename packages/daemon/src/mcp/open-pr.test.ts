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

/** A provider that records what HQ asked it to open (seeded with earlier PRs if given). */
const recording = (earlier: PR[] = []) => {
  const prs: PR[] = [...earlier];
  const provider = {
    kind: "github",
    listPullRequests: () => Promise.resolve([...prs]),
    createPullRequest: (input: { branch: string; title: string; body: string }) => {
      const pr: PR = {
        number: 100 + prs.length,
        branch: input.branch,
        title: input.title,
        body: input.body,
        state: "open",
        headSha: "a".repeat(40),
        updatedAt: "2026-12-05T10:00:00.000Z",
        url: `https://github.com/acme/app/pull/${String(100 + prs.length)}`,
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
      number: 100,
      existed: false,
    });
    // Recorded for the audit.
    const used = [...w.runtime.store.since(0)].filter(
      (e) => e.type === "tool.used" && e.tool === "open_pr",
    );
    expect(used).toHaveLength(1);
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

  it("an earlier attempt's merged PR on the same branch is not this attempt's: a new one opens", async () => {
    const merged: PR = {
      number: 7,
      branch: BRANCH,
      title: "[M1-T01] Add greeting file",
      state: "merged",
      headSha: "b".repeat(40),
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const { prs, providers } = recording([merged]);
    const w = await createAgentWorld(h, { providers });
    const meera = await w.mcp(w.tokens.meera);
    await meera.callTool({ name: "get_my_task", arguments: {} });
    const opened = await meera.callTool({
      name: "open_pr",
      arguments: { taskId: "M1-T01", title: "Add greeting file" },
    });
    expect(resultJson<{ existed: boolean }>(opened).existed).toBe(false);
    expect(prs.filter((pr) => pr.state === "open")).toHaveLength(1);
  });

  it("two calls at once open one PR", async () => {
    const { prs, providers } = recording();
    const w = await createAgentWorld(h, { providers });
    const meera = await w.mcp(w.tokens.meera);
    await meera.callTool({ name: "get_my_task", arguments: {} });
    const args = { taskId: "M1-T01", title: "Add greeting file" };
    const second = await w.mcp(w.tokens.meera);
    await Promise.all([
      meera.callTool({ name: "open_pr", arguments: args }),
      second.callTool({ name: "open_pr", arguments: args }),
    ]);
    expect(prs).toHaveLength(1);
  });

  it("without a provider for the project it says so", async () => {
    const w = await createAgentWorld(h);
    const meera = await w.mcp(w.tokens.meera);
    await meera.callTool({ name: "get_my_task", arguments: {} });
    const res = await meera.callTool({
      name: "open_pr",
      arguments: { taskId: "M1-T01", title: "Add greeting file" },
    });
    expect(res.isError).toBe(true);
    expect(resultText(res)).toContain("cannot open pull requests");
  });
});
