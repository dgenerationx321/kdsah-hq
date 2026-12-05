import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createChildProcessSessionHost,
  createFakeAgentAdapter,
  FAKE_DIR,
  runFakeAgent,
  type FakeScriptInput,
} from "@kdsah-hq/adapters-agent/testing";
import { runGit } from "@kdsah-hq/adapters-git";
import {
  cloneRemote,
  createBareRemote,
  createLocalBareGitProvider,
} from "@kdsah-hq/adapters-git/testing";
import { parseEvent, type Agent, type HqEvent, type RegisterProjectResult } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { mintAgentToken } from "../agents/tokens.js";
import type { ProviderFactory } from "../git/providers.js";
import type { HqHome } from "../home.js";

import { createHarness } from "../testing/harness.js";
import { provisionWorkspace } from "./plain.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

const BRANCH = "meera/M1-T01-add-greeting";

/** The Phase 0 task, as a real agent would do it. */
const SCRIPT: FakeScriptInput = {
  version: 1,
  agent: { name: "Meera" },
  steps: [
    { hook: "SessionStart" },
    { mcp: "get_my_task" },
    { hook: "UserPromptSubmit" },
    { mcp: "set_my_status", args: { text: "Adding the greeting" } },
    { git: "branch" },
    { write: { path: "src/hello.txt", content: "hello from ${task.id}\n" } },
    { git: "commit" },
    { git: "push" },
    { pause_point: "pushed" },
    { open_pr: { title: "[${task.id}] ${task.title}", body: "Adds src/hello.txt" } },
    {
      mcp: "write_handoff",
      args: {
        taskId: "${task.id}",
        summary: "Adds src/hello.txt",
        howToTest: ["cat src/hello.txt"],
      },
    },
    { usage: { model: "fake-small", input: 1200, output: 300 } },
    { hook: "Stop" },
  ],
};

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        resolve(typeof address === "object" && address !== null ? address.port : 0);
      });
    });
  });

/** Daemon + bare remote + registered project + hired agent with an assigned task + its workspace. */
const setup = async (options: { port?: number; script?: FakeScriptInput } = {}) => {
  const home: HqHome = h.home();
  const base = join(home.root, "..", `git-${String(Date.now())}`);
  const bare = await createBareRemote({ dir: base });
  // HQ opens the agent's PR (open_pr, ADR 0066) with the project's provider: here the bare remote.
  const provider = createLocalBareGitProvider({ bare, defaultBranch: "main" });
  const providers: ProviderFactory = {
    forProject: () => provider,
    createRepository: () => Promise.reject(new Error("not in this test")),
  };
  const daemon = await h.daemon(home, {
    providers,
    ...(options.port === undefined ? {} : { port: options.port }),
  });
  const repo = await cloneRemote(bare, join(base, "user repo"));
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: repo } })
  ).json()) as RegisterProjectResult;
  const runtime = daemon.registry.runtime(project.id);
  const { token, tokenHash } = mintAgentToken();
  runtime.store.appendMany(
    [ev("agent.hired", { tokenHash }), ev("task.created"), ev("task.assigned", { branch: BRANCH })],
    { actor: "hq" },
  );
  const row = runtime.engine.state("agents").meera;
  if (row === undefined) throw new Error("agent missing");
  const agent: Agent = { ...row };
  const adapter = createFakeAgentAdapter({
    hqUrl: () => daemon.url,
    tokenFor: () => token,
    scriptFor: () => options.script ?? SCRIPT,
    provider: { kind: "local", bare },
  });
  const workspace = await provisionWorkspace({
    home,
    projectId: project.id,
    agent,
    remote: bare,
    adapter,
  });
  const logs: Record<string, unknown>[] = [];
  const run = (env: Record<string, string> = {}) =>
    runFakeAgent({ workspace, env, log: (line) => logs.push(line), mcpRetryMs: 20_000 });
  return {
    home,
    daemon,
    providers,
    bare,
    runtime,
    workspace,
    adapter,
    agent,
    run,
    logs,
    projectId: project.id,
  };
};

const events = (runtime: { store: { since(id: number): Iterable<HqEvent & { id: number }> } }) => [
  ...runtime.store.since(0),
];

describe("fake agent (in-process runner, real daemon, real git)", () => {
  it("takes the task to an open PR through hooks, Team MCP and git, like a real agent", async () => {
    const { run, runtime, bare, workspace, logs } = await setup();
    expect(await run()).toBe(0);
    expect(logs.at(-1)).toMatchObject({ action: "done" });

    expect(runtime.engine.state("tasks")["M1-T01"]?.status).toBe("in_progress");
    const author = (await runGit(["log", "-1", "--format=%an|%B", BRANCH], { cwd: bare })).stdout;
    expect(author).toMatch(/^Meera \(KDSah-HQ\)\|Add greeting file/);
    expect(author).toContain("HQ-Task: M1-T01");
    expect((await runGit(["show", `${BRANCH}:src/hello.txt`], { cwd: bare })).stdout).toBe(
      "hello from M1-T01\n",
    );

    const prs = await createLocalBareGitProvider({ bare }).listPullRequests();
    expect(prs).toEqual([
      expect.objectContaining({
        number: 1,
        branch: BRANCH,
        title: "[M1-T01] Add greeting file",
        state: "open",
      }),
    ]);

    const types = events(runtime).map((e) => e.type);
    expect(types).toContain("handoff.written");
    const toolUses = events(runtime).flatMap((e) =>
      e.type === "tool.used" ? [`${e.tool}:${e.target ?? ""}`] : [],
    );
    expect(toolUses).toEqual([
      "set_my_status:Adding the greeting",
      "Write:src/hello.txt",
      "open_pr:#1",
    ]);
    expect(runtime.engine.state("agents").meera?.status).toBe("idle");
    expect(readFileSync(join(workspace, FAKE_DIR, "transcript.jsonl"), "utf8")).toContain(
      '"model":"fake-small"',
    );
    expect((await runGit(["status", "--porcelain"], { cwd: workspace })).stdout).toBe("");
  });

  it("running the same script again changes nothing in git or the PRs (idempotent resume)", async () => {
    const { run, bare } = await setup();
    expect(await run()).toBe(0);
    const head = (await runGit(["rev-parse", BRANCH], { cwd: bare })).stdout;
    expect(await run()).toBe(0);
    expect((await runGit(["rev-parse", BRANCH], { cwd: bare })).stdout).toBe(head);
    expect(await createLocalBareGitProvider({ bare }).listPullRequests()).toHaveLength(1);
  });

  it("drops hooks while the daemon is down and retries MCP until it is back", async () => {
    const port = await freePort();
    const { run, daemon, home, logs, projectId, providers } = await setup({ port });
    await daemon.stop();
    const running = run();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const again = await h.daemon(home, { port, providers });
    expect(await running).toBe(0);
    expect(logs.some((l) => l.action === "hook-dropped")).toBe(true);
    expect(logs.some((l) => l.action === "mcp-retry")).toBe(true);

    expect(again.registry.runtime(projectId).engine.state("tasks")["M1-T01"]?.status).toBe(
      "in_progress",
    );
  });

  it("waits at a pause point for the harness, and does not pause again after a restart", async () => {
    const { run, workspace, bare } = await setup();
    const paused = join(workspace, FAKE_DIR, "paused-pushed");
    const running = run({ KDSAH_FAKE_PAUSE: "pushed" });
    while (!existsSync(paused)) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await createLocalBareGitProvider({ bare }).listPullRequests()).toEqual([]);
    rmSync(paused);
    expect(await running).toBe(0);
    expect(await run({ KDSAH_FAKE_PAUSE: "pushed" })).toBe(0);
  });
});

describe("fake agent as a real detached process", () => {
  it("survives a new session host instance and stops when killed", async () => {
    const { workspace, adapter, agent } = await setup({
      script: {
        version: 1,
        agent: { name: "Meera" },
        steps: [{ hook: "SessionStart" }, { stall: 60_000 }],
      },
    });
    const host = createChildProcessSessionHost({ workspaceOf: () => workspace });
    await host.start(agent, adapter.launchCommand(agent), workspace, {});
    const log = join(workspace, FAKE_DIR, "output.log");
    const started = Date.now() + 15_000;
    while (
      !(existsSync(log) && readFileSync(log, "utf8").includes('"action":"step"')) &&
      Date.now() < started
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await host.isAlive("meera")).toBe(true);
    const afterRestart = createChildProcessSessionHost({ workspaceOf: () => workspace });
    expect(await afterRestart.isAlive("meera")).toBe(true);
    await afterRestart.kill("meera");
    const deadline = Date.now() + 10_000;
    while ((await afterRestart.isAlive("meera")) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await afterRestart.isAlive("meera")).toBe(false);
    expect(readFileSync(join(workspace, FAKE_DIR, "output.log"), "utf8")).toContain(
      '"action":"step"',
    );
  });
});

describe("review of PR #12", () => {
  it("a resumed agent whose PR was already merged opens no second PR and pushes nothing", async () => {
    const { run, bare, runtime } = await setup();
    expect(await run()).toBe(0);
    const provider = createLocalBareGitProvider({ bare });
    // HQ links the PR to the task as its poller would (this test runs no poller)…
    const pr = (await provider.listPullRequests())[0];
    runtime.store.append(ev("pr.opened", { headSha: pr?.headSha }), { actor: "hq" });
    // …then the user merges it.
    await provider.merge(1);
    const mainBefore = (await runGit(["rev-parse", "main"], { cwd: bare })).stdout;
    expect(await run()).toBe(0);
    expect((await provider.listPullRequests()).map((pr) => [pr.number, pr.state])).toEqual([
      [1, "merged"],
    ]);
    expect((await runGit(["rev-parse", "main"], { cwd: bare })).stdout).toBe(mainBefore);
  });

  it("fails at once on a rejected token instead of retrying for a minute", async () => {
    const { run, workspace, logs } = await setup();
    const file = join(workspace, FAKE_DIR, "config.json");
    const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...config, token: "z".repeat(43) }));
    const started = Date.now();
    expect(await run()).toBe(1);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(logs.some((l) => l.action === "mcp-retry")).toBe(false);
  });
});
