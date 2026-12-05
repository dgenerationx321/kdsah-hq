import { afterEach, describe, expect, it } from "vitest";
import { createLocalBareGitProvider } from "@kdsah-hq/adapters-git/testing";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, createGateWorld, waitFor, type GateWorld } from "./gate-world.js";

/** The fake agent's own log (one JSON object per line). */
const agentLog = (w: GateWorld): Record<string, unknown>[] => {
  const file = join(w.workspace(), ".fake-agent", "output.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};

/**
 * THE PHASE 0 GATE (full-project.md §1.21): a fake agent takes a scripted task to a merged PR on a local
 * bare git remote, and a daemon restart in the middle resumes correctly. Real processes throughout: a
 * real daemon process (hard-killed), detached fake-agent processes, real git, the real CLI.
 */

const worlds: GateWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.cleanup();
});

const world = async (name: string): Promise<GateWorld> => {
  const w = await createGateWorld(name);
  worlds.push(w);
  await w.registerAndSeed();
  return w;
};

/** Waits for the merge item, approves it, and waits for the task to be done. */
const approveWhenReady = async (w: GateWorld): Promise<void> => {
  let actionId: string | undefined;
  await waitFor(async () => (actionId = await w.openMergeItem()) !== undefined, "a merge item");
  expect(await w.approve(actionId ?? "")).toBe(200);
  await waitFor(
    async () => (await w.snapshot()).tasks["M1-T01"]?.status === "done",
    "the task to be done",
  );
};

describe("Phase 0 gate", () => {
  it("S1 — no crash: the fake agent's task goes all the way to a merged PR", async () => {
    const w = await world("s1");
    await w.startDaemon(); // recovery starts the seeded agent
    await approveWhenReady(w);
    await w.assertResumedCorrectly();
    expect(w.restarts()).toBe(1);
  }, 300_000);

  it("S2 — daemon hard-killed after the push; the agent keeps working and the restart resumes", async () => {
    const w = await world("s2");
    w.writeConfig({ KDSAH_FAKE_PAUSE: "pushed" });
    await w.startDaemon();
    await waitFor(() => w.paused("pushed"), "the agent to push its branch");

    await w.hardKillDaemon();
    // The agent goes on to open its PR, which HQ opens for it (open_pr, ADR 0066): while HQ is down the
    // call keeps retrying and no PR exists — the agent never goes around HQ.
    w.release("pushed");
    await waitFor(
      () => agentLog(w).some((l) => l.action === "mcp-retry" && l.tool === "open_pr"),
      "the agent to be retrying open_pr while HQ is down",
    );
    expect(
      (await createLocalBareGitProvider({ bare: w.bare }).listPullRequests()).some(
        (p) => p.branch === BRANCH,
      ),
    ).toBe(false);
    expect(await w.agentAlive()).toBe(true);

    w.writeConfig({});
    await w.startDaemon(); // the agent is alive, so recovery leaves it; its retried call opens the PR
    await waitFor(
      async () =>
        (await createLocalBareGitProvider({ bare: w.bare }).listPullRequests()).some(
          (p) => p.branch === BRANCH,
        ),
      "HQ to open the agent's PR once it is back",
    );
    await approveWhenReady(w);
    await w.assertResumedCorrectly();
    expect(w.restarts()).toBe(1); // never restarted: it survived the daemon crash
  }, 300_000);

  it("S3 — daemon and agent both killed after the PR; recovery restarts the agent and it resumes", async () => {
    const w = await world("s3");
    w.writeConfig({ KDSAH_FAKE_PAUSE: "pr-opened" });
    await w.startDaemon();
    await waitFor(() => w.paused("pr-opened"), "the agent to open its PR");

    await w.hardKillDaemon();
    await w.killAgent();
    w.release("pr-opened");

    w.writeConfig({});
    await w.startDaemon(); // recovery: agent has work, no session → restart with a new token
    await waitFor(() => w.agentAlive(), "recovery to restart the agent");
    await approveWhenReady(w);
    await w.assertResumedCorrectly(); // exactly one pr.opened: the resumed agent opened no second PR
    expect(w.restarts()).toBe(2);
  }, 300_000);

  it("S4 — daemon hard-killed while the merge item is open; the PR is merged on the provider meanwhile", async () => {
    const w = await world("s4");
    await w.startDaemon();
    await waitFor(async () => (await w.openMergeItem()) !== undefined, "a merge item");

    await w.hardKillDaemon();
    const provider = createLocalBareGitProvider({ bare: w.bare });
    await provider.listPullRequests();
    await provider.merge(1); // the user merges "on GitHub" while HQ is down

    await w.startDaemon(); // reconcile on start records pr.merged once and finishes the task
    await waitFor(
      async () => (await w.snapshot()).tasks["M1-T01"]?.status === "done",
      "the task to be done",
    );
    expect(await w.openMergeItem()).toBeUndefined();
    await w.assertResumedCorrectly();
  }, 300_000);
});
