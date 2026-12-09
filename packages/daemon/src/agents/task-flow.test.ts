import { createServer } from "node:net";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createChildProcessSessionHost,
  createFakeAgentAdapter,
  type FakeScriptInput,
} from "@kdsah-hq/adapters-agent/testing";
import { runGit } from "@kdsah-hq/adapters-git";
import {
  cloneRemote,
  commitFile,
  createBareRemote,
  createLocalBareGitProvider,
} from "@kdsah-hq/adapters-git/testing";
import {
  HqError,
  WAKE_NUDGE,
  parseEvent,
  type ActionRow,
  type AgentAdapter,
  type HqEvent,
  type RegisterProjectResult,
  type SetupStateView,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { loadRole } from "@kdsah-hq/skills";
import { createChecksRunner } from "../checks/runner.js";
import { passThroughGateRunner } from "../flow/pass-through-gates.js";
import type { HqHome } from "../home.js";
import type { RunningDaemon } from "../lifecycle/daemon.js";
import { addPasskey, putSettings, resolveAction } from "../testing/approvals-kit.js";
import { createHarness } from "../testing/harness.js";
import { mintAgentToken } from "./tokens.js";
import type { AgentWiring } from "./supervisor.js";

// These flows run real git and real child processes, and some wait up to 45 s for HQ's timers; under a
// full parallel suite on a busy machine the default 30 s per test is too short (never a shorter wait).
vi.setConfig({ testTimeout: 120_000 });

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

const BRANCH = "meera/M1-T01-add-greeting";
/** A QA gate agent: reads its review and passes PR #1 (P2-11). */
const GATE_SCRIPT: FakeScriptInput = {
  version: 1,
  agent: { name: "Quinn" },
  steps: [
    { hook: "SessionStart" },
    { mcp: "get_my_task" },
    { mcp: "submit_gate_report", args: { prNumber: 1, verdict: "pass", findings: [] } },
    { hook: "Stop" },
  ],
};

const SCRIPT: FakeScriptInput = {
  version: 1,
  agent: { name: "Meera" },
  steps: [
    { hook: "SessionStart" },
    { mcp: "get_my_task" },
    { hook: "UserPromptSubmit" },
    { git: "branch" },
    { write: { path: "src/hello.txt", content: "hello\n" } },
    { git: "commit" },
    { git: "push" },
    { open_pr: { title: "[${task.id}] ${task.title}", body: "Adds src/hello.txt" } },
    {
      mcp: "write_handoff",
      args: {
        taskId: "${task.id}",
        summary: "Adds src/hello.txt",
        howToTest: ["cat src/hello.txt"],
      },
    },
    { hook: "Stop" },
    { wait_for: { pr_state: "merged", timeoutMs: 120_000 } },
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

const until = async (
  check: () => boolean | Promise<boolean>,
  what: string,
  ms = 60_000,
): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

type Host = ReturnType<typeof createChildProcessSessionHost>;

const wiringFor = (
  home: HqHome,
  bare: string,
  port: number,
  wrapHost: (host: Host) => Host = (host) => host,
  checks?: Record<string, string>,
  noAuthor = false,
  extra: Partial<AgentWiring> = {},
  billing: "api" | "subscription" = "subscription",
  wrapAdapter: (adapter: AgentAdapter) => AgentAdapter = (adapter) => adapter,
): AgentWiring => ({
  ...extra,
  pollMs: 150,
  scheduleMs: 150,
  forProject: (projectId, tokens) => ({
    adapterFor: () =>
      wrapAdapter(
        createFakeAgentAdapter({
          hqUrl: () => `http://127.0.0.1:${String(port)}`,
          tokenFor: (agentId) => tokens.tokenFor(agentId),
          scriptFor: (agent) => (agent.role === "qa" ? GATE_SCRIPT : SCRIPT),
          provider: { kind: "local", bare },
        }),
      ),
    sessionHost: wrapHost(
      createChildProcessSessionHost({
        workspaceOf: (id) => join(home.agentsDir(projectId), id),
      }),
    ),
    provider: createLocalBareGitProvider({ bare }),
    remote: bare,
    billingOf: () => billing,
    gateRunner:
      checks === undefined
        ? passThroughGateRunner
        : createChecksRunner({
            cloneDir: join(home.projectDir(projectId), "checks"),
            authorOf: () =>
              noAuthor
                ? undefined
                : { workspace: join(home.agentsDir(projectId), "meera"), sandboxMode: "lite" },
            config: () => ({ checks }),
          }),
  }),
});

/** A daemon with agent wiring, a bare remote, a registered project and task M1-T01 assigned to meera. */
const setup = async (
  options: {
    wrapHost?: (host: Host) => Host;
    scheduled?: boolean;
    paused?: boolean;
    checks?: Record<string, string>;
    noAuthor?: boolean;
    /** Also hire a QA gate agent (P2-11). */
    gate?: boolean;
    /** Wiring overrides (watchdog timing in tests). */
    wiring?: Partial<AgentWiring>;
    /** Every agent's billing mode (ADR 0032). */
    billing?: "api" | "subscription";
    /** Changes the fake adapter (a start held by its CLI, ADR 0075). */
    wrapAdapter?: (adapter: AgentAdapter) => AgentAdapter;
  } = {},
) => {
  const home = h.home();
  const port = await freePort();
  const base = join(home.root, "..", `flow-${String(Date.now())}`);
  const bare = await createBareRemote({ dir: base });
  const repo = await cloneRemote(bare, join(base, "repo"));
  const wiring = wiringFor(
    home,
    bare,
    port,
    options.wrapHost,
    options.checks,
    options.noAuthor,
    options.wiring,
    options.billing,
    options.wrapAdapter,
  );
  const daemon = await h.daemon(home, { port, agents: wiring });
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: repo } })
  ).json()) as RegisterProjectResult;
  // The user adds a passkey before any agent exists (ADR 0011).
  const passkey = await addPasskey(h, daemon);
  const runtime = daemon.registry.runtime(project.id);
  if (options.paused === true) daemon.registry.pause(project.id);
  if (options.gate === true) {
    runtime.store.appendMany(
      [
        ev("agent.hired", {
          agentId: "quinn",
          name: "Quinn",
          role: "qa",
          tokenHash: mintAgentToken().tokenHash,
        }),
        ev("agent.state", { agentId: "quinn", status: "idle", reason: undefined }),
      ],
      { actor: "hq" },
    );
  }
  runtime.store.appendMany(
    options.scheduled === true
      ? // An idle agent and a todo task: the scheduler assigns it (P2-05).
        [
          ev("agent.hired", { tokenHash: mintAgentToken().tokenHash }),
          ev("agent.state", { status: "idle", reason: undefined }),
          ev("task.created"),
        ]
      : [
          ev("agent.hired", { tokenHash: mintAgentToken().tokenHash }),
          ev("task.created"),
          ev("task.assigned", { branch: BRANCH }),
        ],
    { actor: "hq" },
  );
  const sessions = createChildProcessSessionHost({
    workspaceOf: (id) => join(home.agentsDir(project.id), id),
  });
  h.defer(() => sessions.kill("meera"));
  h.defer(() => sessions.kill("quinn"));
  return {
    home,
    port,
    bare,
    repo,
    wiring,
    daemon,
    runtime,
    projectId: project.id,
    sessions,
    passkey,
  };
};

const task = (daemon: RunningDaemon, projectId: string) =>
  daemon.registry.runtime(projectId).engine.state("tasks")["M1-T01"];
const openMergeItem = (daemon: RunningDaemon, projectId: string): ActionRow | undefined =>
  Object.values(daemon.registry.runtime(projectId).engine.state("actions")).find(
    (a) => a.kind === "merge" && a.status === "open",
  );

const toReady = async (s: Awaited<ReturnType<typeof setup>>) => {
  await s.daemon.supervisor?.startAgent(s.projectId, "meera");
  await until(() => openMergeItem(s.daemon, s.projectId) !== undefined, "a merge item");
  expect(task(s.daemon, s.projectId)?.status).toBe("ready_to_merge");
  const item = openMergeItem(s.daemon, s.projectId);
  if (item === undefined) throw new Error("no merge item");
  return item;
};

const resolve = (
  s: Awaited<ReturnType<typeof setup>>,
  actionId: string,
  decision: "approve" | "deny",
) => resolveAction(h, s.daemon, s.passkey, s.projectId, actionId, { decision });

describe("task flow: agent PR → checks → merge item → user decision", () => {
  it("approve merges through the provider, finishes the task and resolves the item once", async () => {
    const s = await setup();
    const item = await toReady(s);
    const approved = await resolve(s, item.id, "approve");
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ status: "resolved", resolution: "approved" });
    expect(task(s.daemon, s.projectId)?.status).toBe("done");
    expect((await runGit(["show", "main:src/hello.txt"], { cwd: s.bare })).stdout).toBe("hello\n");
    const types = [...s.runtime.store.since(0)].map((e) => e.type);
    expect(types.filter((t) => t === "pr.opened")).toHaveLength(1);
    expect(types.filter((t) => t === "pr.merged")).toHaveLength(1);
    expect((await resolve(s, item.id, "approve")).status).toBe(409);
    expect((await resolve(s, "nope_000000", "approve")).status).toBe(404);
  });

  it("the merge item's diff is the PR at exactly the head the approval binds to (ADR 0051)", async () => {
    const s = await setup();
    const item = await toReady(s);
    const pr = s.runtime.engine.state("pullRequests")[String(item.prNumber)];
    const res = await h.api(
      s.daemon,
      `/api/projects/${s.projectId}/prs/${String(item.prNumber)}/diff`,
    );
    expect(res.status).toBe(200);
    const diff = (await res.json()) as {
      prNumber: number;
      head: string;
      truncated: boolean;
      files: { path: string; status: string; additions: number; patch?: string }[];
    };
    expect(diff).toMatchObject({ prNumber: item.prNumber, head: pr?.headSha, truncated: false });
    expect(diff.files).toEqual([
      expect.objectContaining({ path: "src/hello.txt", status: "added", additions: 1 }),
    ]);
    expect(diff.files[0]?.patch).toContain("+hello");
    // Read again: the same head gives the same answer (from the cache).
    const again = await h.api(
      s.daemon,
      `/api/projects/${s.projectId}/prs/${String(item.prNumber)}/diff`,
    );
    expect(await again.json()).toEqual(diff);
    // The passkey confirms only the head the user saw: an older one is refused (ADR 0051).
    const options = (head: string) =>
      h.api(s.daemon, "/api/approvals/options", {
        body: { projectId: s.projectId, actionId: item.id, decision: "approve", head },
      });
    expect((await options(diff.head)).status).toBe(200);
    const stale = await options("0".repeat(40));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "CONFLICT" });
    expect((await h.api(s.daemon, `/api/projects/${s.projectId}/prs/999/diff`)).status).toBe(404);
    expect((await h.api(s.daemon, `/api/projects/${s.projectId}/prs/x1/diff`)).status).toBe(400);
  });

  it("a started agent gets its skills and role file; neither reaches the repository (P2-03)", async () => {
    const s = await setup();
    const item = await toReady(s);
    const workspace = join(s.home.agentsDir(s.projectId), "meera");
    for (const name of ["hq-protocol", "git-workflow", "dev-task-workflow", "handoff-writing"]) {
      expect(existsSync(join(workspace, ".agents", "skills", name, "SKILL.md"))).toBe(true);
    }
    const role = readFileSync(join(workspace, ".kdsah-hq-role.md"), "utf8");
    expect(role).toContain(loadRole("frontend-dev").mission);
    expect(role).toContain("## Project knowledge");
    expect((await runGit(["status", "--porcelain"], { cwd: workspace })).stdout).not.toMatch(
      /\.agents|kdsah-hq-role/u,
    );
    expect((await resolve(s, item.id, "approve")).status).toBe(200);
    const tree = (await runGit(["ls-tree", "-r", "--name-only", "main"], { cwd: s.bare })).stdout;
    expect(tree).not.toMatch(/\.agents|kdsah-hq-role/u);
  });

  it("red checks send the task back to its author with the output (P2-10)", async () => {
    const s = await setup({
      checks: { lint: `node -e "console.error('src/hello.txt: not allowed'); process.exit(1)"` },
    });
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(
      () => [...s.runtime.store.since(0)].some((e) => e.type === "gate.failed"),
      "the checks to fail",
    );
    const failed = [...s.runtime.store.since(0)].find((e) => e.type === "gate.failed");
    expect(failed).toMatchObject({ gate: "checks" });
    const told = Object.values(s.runtime.engine.state("messages")).find(
      (m) => m.toId === "meera" && m.fromId === "hq" && m.body.includes("checks failed"),
    );
    expect(told?.body).toContain("src/hello.txt: not allowed");
    expect(openMergeItem(s.daemon, s.projectId)).toBeUndefined();
  });

  it("HQ's own trouble running the checks is no verdict on the PR (ADR 0029)", async () => {
    const s = await setup({ checks: { lint: "node -e 0" }, noAuthor: true });
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => task(s.daemon, s.projectId)?.status === "checks", "the PR to reach checks");
    await new Promise((r) => setTimeout(r, 1_500));
    const types = [...s.runtime.store.since(0)].map((e) => e.type);
    expect(types).not.toContain("gate.failed");
    expect(types).not.toContain("gate.passed");
    expect(task(s.daemon, s.projectId)?.status).toBe("checks");
  });

  it("the team's gate reviews the PR before the merge item opens (P2-11)", async () => {
    const s = await setup({ gate: true });
    const item = await toReady(s);
    const passed = [...s.runtime.store.since(0)].filter(
      (e) => e.type === "gate.passed" && e.gate === "qa",
    );
    expect(passed).toHaveLength(1);
    const started = [...s.runtime.store.since(0)].find(
      (e) => e.type === "gate.started" && e.gate === "qa",
    );
    expect(started).toMatchObject({ agentId: "quinn", round: 1 });
    expect(item.prNumber).toBe(1);
  });

  it("deny sends the task back to its author (ADR 0003)", async () => {
    const s = await setup();
    const item = await toReady(s);
    expect((await resolve(s, item.id, "deny")).status).toBe(200);
    expect(task(s.daemon, s.projectId)?.status).toBe("in_progress");
    expect(s.runtime.engine.state("actions")[item.id]).toMatchObject({
      status: "resolved",
      resolution: "denied",
    });
  });

  it("a merge conflict is reported plainly and the item stays open", async () => {
    const s = await setup();
    const item = await toReady(s);
    const other = await cloneRemote(s.bare, join(s.repo, "..", "other"));
    await commitFile(other, "src/hello.txt", "conflicting\n");
    await runGit(["push", "--quiet", "origin", "main"], { cwd: other });
    const response = await resolve(s, item.id, "approve");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "CONFLICT" });
    expect(openMergeItem(s.daemon, s.projectId)?.id).toBe(item.id);
  });
});

describe("scheduler (P2-05)", () => {
  it("assigns a todo task to an idle agent, tells it, and starts its session", async () => {
    const s = await setup({ scheduled: true });
    await until(
      () => task(s.daemon, s.projectId)?.status !== "todo",
      "the scheduler to assign the task",
    );
    expect(task(s.daemon, s.projectId)).toMatchObject({
      assignee: "meera",
      branch: "meera/M1-T01-add-greeting-file",
    });
    const told = Object.values(s.runtime.engine.state("messages")).find(
      (m) => m.toId === "meera" && m.fromId === "hq",
    );
    expect(told?.body).toMatch(/Task M1-T01 is yours/u);
    await until(() => s.sessions.isAlive("meera"), "the assigned agent to start");
  });

  it("assigns nothing while the project is paused", async () => {
    const s = await setup({ scheduled: true, paused: true });
    await new Promise((r) => setTimeout(r, 1_000));
    expect(task(s.daemon, s.projectId)?.status).toBe("todo");
  });

  it("gives the task back when its agent cannot start", async () => {
    const s = await setup({
      scheduled: true,
      wrapHost: (host) => ({
        ...host,
        start: () => Promise.reject(new Error("no terminal")),
      }),
    });
    await until(
      () =>
        [...s.runtime.store.since(0)].some(
          (e) => e.type === "task.status" && e.to === "todo" && e.from === "assigned",
        ),
      "the task to go back to the queue",
    );
    expect(task(s.daemon, s.projectId)?.status).toBe("todo");
    // Its agent went offline (revoked), so it is not picked again in a loop.
    expect(s.runtime.engine.state("agents").meera?.status).toBe("offline");
  });
});

describe("watchdog and emergency stop (P2-13)", () => {
  /** Windows of 0.005 minutes (300 ms), checked every 150 ms. */
  const fast: Partial<AgentWiring> = { watchdogMs: 150, watchdogMinutes: () => 0.005 };
  const events = (s: Awaited<ReturnType<typeof setup>>) => [...s.runtime.store.since(0)];

  it("nudges a silent working agent, then restarts it with the resume prompt", async () => {
    const s = await setup({ wiring: fast });
    // meera is working on her task but goes silent (no session, no events of her own).
    s.runtime.store.append(ev("agent.state", { status: "working", reason: undefined }), {
      actor: "hq",
    });
    await until(
      () => events(s).some((e) => e.type === "watchdog.stuck" && e.action === "restart"),
      "the watchdog to restart the agent",
    );
    const strikes = events(s).flatMap((e) =>
      e.type === "watchdog.stuck" ? [[e.strike, e.action]] : [],
    );
    expect(strikes).toEqual([
      [1, "nudge"],
      [2, "restart"],
    ]);
    // The restart started her session with her task.
    await until(() => s.sessions.isAlive("meera"), "the agent to be restarted");
  });

  it("escalates an offline agent whose restarts fail, and gives its task back", async () => {
    const s = await setup({
      wiring: fast,
      wrapHost: (host) => ({ ...host, start: () => Promise.reject(new Error("no terminal")) }),
    });
    s.runtime.store.append(ev("agent.state", { status: "offline", reason: undefined }), {
      actor: "hq",
    });
    await until(
      () => events(s).some((e) => e.type === "watchdog.stuck" && e.action === "escalate"),
      "the watchdog to escalate",
    );
    expect(task(s.daemon, s.projectId)?.status).toBe("todo");
    const item = Object.values(s.runtime.engine.state("actions")).find(
      (a) => a.kind === "escalation",
    );
    expect(item).toMatchObject({ agentId: "meera", taskId: "M1-T01", status: "open" });
    const lead = Object.values(s.runtime.engine.state("messages")).find((m) => m.toId === "lead");
    expect(lead?.body).toMatch(/meera on task M1-T01 has shown no activity/u);
  });

  it("restarts a session held at its CLI's first-run question once its folder trust is lost (ADR 0075)", async () => {
    // The first start hangs without ever reporting in (Claude Code waiting at its trust question) and its
    // trust entry is gone; the restart writes the config again and the session runs normally.
    let configs = 0;
    const held = () => configs < 2;
    const s = await setup({
      wiring: { startCheckMs: 300 },
      wrapAdapter: (adapter) => ({
        ...adapter,
        // Each start writes the config first: the second one (the repair) puts the trust back.
        writeConfig: async (agent, workspace) => {
          configs += 1;
          await adapter.writeConfig(agent, workspace);
        },
        launchCommand: (agent) =>
          held()
            ? [process.execPath, "-e", "setTimeout(() => {}, 60000)"]
            : adapter.launchCommand(agent),
        startBlocked: () => held(),
      }),
    });
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => s.sessions.isAlive("meera"), "the held session to start");
    expect(s.runtime.engine.state("agents").meera?.status).toBe("provisioning");
    const starts = () =>
      [...s.runtime.store.since(0)].filter(
        (e) => e.type === "agent.state" && e.agentId === "meera" && e.status === "provisioning",
      ).length;
    const before = starts();
    await until(() => starts() > before, "the repair restart");
    await until(
      () => s.runtime.engine.state("agents").meera?.status !== "provisioning",
      "the restarted session to report in",
    );
    expect(starts()).toBe(before + 1);
  });

  it("never restarts a session that reports in, or one held by something a restart cannot fix", async () => {
    const s = await setup({
      wiring: { startCheckMs: 300 },
      wrapAdapter: (adapter) => ({
        ...adapter,
        launchCommand: () => [process.execPath, "-e", "setTimeout(() => {}, 60000)"],
        startBlocked: () => false,
      }),
    });
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => s.sessions.isAlive("meera"), "the session to start");
    await new Promise((r) => setTimeout(r, 1_500));
    const starts = [...s.runtime.store.since(0)].filter(
      (e) => e.type === "agent.state" && e.agentId === "meera" && e.status === "provisioning",
    );
    expect(starts).toHaveLength(1);
  });

  it("after an emergency stop the watchdog restarts nobody", async () => {
    const s = await setup({ wiring: fast });
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => s.sessions.isAlive("meera"), "the agent to start");
    await h.api(s.daemon, `/api/projects/${s.projectId}/emergency-stop`, { method: "POST" });
    // Many watchdog windows pass: a stopped agent with work must stay stopped.
    await new Promise((r) => setTimeout(r, 2_000));
    expect(events(s).some((e) => e.type === "watchdog.stuck")).toBe(false);
    expect(await s.sessions.isAlive("meera")).toBe(false);
    expect(s.runtime.engine.state("agents").meera?.status).toBe("offline");
  });

  it("after an emergency stop and a resume, the agent with work is started again", async () => {
    const s = await setup({ wiring: fast });
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => s.sessions.isAlive("meera"), "the agent to start");
    await h.api(s.daemon, `/api/projects/${s.projectId}/emergency-stop`, { method: "POST" });
    expect(await s.sessions.isAlive("meera")).toBe(false);
    // While paused nothing may start it, by hand or otherwise.
    const refused: unknown = await s.daemon.supervisor
      ?.startAgent(s.projectId, "meera")
      .catch((e: unknown) => e);
    expect((refused as { code?: string }).code).toBe("CONFLICT");
    await h.api(s.daemon, `/api/projects/${s.projectId}/resume`, { method: "POST" });
    await until(() => s.sessions.isAlive("meera"), "the watchdog to start the agent again");
  });

  it("pause stops every agent and frees its session; resume starts the agent with work again at once", async () => {
    // The real watchdog windows (15+ minutes): only the resume itself can bring the agent back in time.
    const s = await setup();
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => s.sessions.isAlive("meera"), "the agent to start");
    const res = await h.api(s.daemon, `/api/projects/${s.projectId}/pause`, { method: "POST" });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ id: s.projectId, status: "paused" });
    expect(await s.sessions.isAlive("meera")).toBe(false);
    expect(s.runtime.engine.state("agents").meera).toMatchObject({
      status: "offline",
      reason: "project",
    });
    expect(events(s).find((e) => e.type === "project.paused")).toMatchObject({ reason: "user" });
    expect(events(s).some((e) => e.type === "emergency.stop")).toBe(false);
    // Many watchdog windows pass while paused: nobody comes back.
    await new Promise((r) => setTimeout(r, 1_000));
    expect(await s.sessions.isAlive("meera")).toBe(false);
    // Pausing again changes nothing.
    expect(
      (await h.api(s.daemon, `/api/projects/${s.projectId}/pause`, { method: "POST" })).status,
    ).toBe(200);
    expect(events(s).filter((e) => e.type === "project.paused")).toHaveLength(1);
    await h.api(s.daemon, `/api/projects/${s.projectId}/resume`, { method: "POST" });
    await until(() => s.sessions.isAlive("meera"), "the resume to start the agent again", 15_000);
    // Back from a pause, not from being stuck: no watchdog strike.
    expect(events(s).some((e) => e.type === "watchdog.stuck")).toBe(false);
  });

  /** A live lead that sits idle, its terminal writes recorded (no real session needed). */
  const liveIdleLead = async (extra: Partial<AgentWiring> = {}) => {
    const writes: [string, string][] = [];
    const s = await setup({
      wiring: { ...fast, ...extra },
      wrapHost: (host) => ({
        ...host,
        isAlive: (id) => (id === "leela" ? Promise.resolve(true) : host.isAlive(id)),
        write: (id, text) => {
          writes.push([id, text]);
          if (id !== "leela") host.write(id, text);
        },
      }),
    });
    s.runtime.store.appendMany(
      [
        ev("agent.hired", {
          agentId: "leela",
          name: "Leela",
          role: "lead",
          tokenHash: mintAgentToken().tokenHash,
        }),
        ev("agent.state", { agentId: "leela", status: "idle", reason: undefined }),
      ],
      { actor: "hq" },
    );
    const nudges = () => writes.filter(([id, text]) => id === "leela" && text === WAKE_NUDGE);
    return { s, nudges };
  };

  it("nudges a live idle lead whose message stayed unread, once per 2 minutes (ADR 0073)", async () => {
    const { s, nudges } = await liveIdleLead({ leadMailRetryMs: 300 });
    s.runtime.store.append(ev("message.sent", { fromId: "user", toId: "lead", kind: "decision" }), {
      actor: "user",
    });
    await until(() => nudges().length > 0, "the lead to be nudged");
    await new Promise((r) => setTimeout(r, 1_000));
    expect(nudges()).toHaveLength(1);
  });

  it("does not wake a paused project's lead; the nudge comes after the resume", async () => {
    const { s, nudges } = await liveIdleLead({ leadMailRetryMs: 300 });
    s.daemon.registry.pause(s.projectId);
    s.runtime.store.append(ev("message.sent", { fromId: "user", toId: "lead", kind: "info" }), {
      actor: "user",
    });
    // New input wakes the lead this way (input route): never while paused.
    s.daemon.supervisor?.wake(s.projectId, "leela");
    await new Promise((r) => setTimeout(r, 1_000));
    expect(nudges()).toHaveLength(0);
    await h.api(s.daemon, `/api/projects/${s.projectId}/resume`, { method: "POST" });
    await until(() => nudges().length > 0, "the lead to be nudged after the resume");
  });

  it("emergency stop pauses the project and stops every agent at once", async () => {
    const s = await setup();
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => s.sessions.isAlive("meera"), "the agent to start");
    const response = await h.api(s.daemon, `/api/projects/${s.projectId}/emergency-stop`, {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ stopped: [s.projectId], failed: [] });
    expect(s.daemon.registry.get(s.projectId).status).toBe("paused");
    expect(await s.sessions.isAlive("meera")).toBe(false);
    expect(s.runtime.engine.state("agents").meera?.status).toBe("offline");
    const kinds = events(s).map((e) => e.type);
    expect(kinds).toContain("emergency.stop");
    expect(events(s).find((e) => e.type === "project.paused")).toMatchObject({
      reason: "emergency",
    });
    const all = await h.api(s.daemon, "/api/emergency-stop", { method: "POST" });
    expect(((await all.json()) as { stopped: string[] }).stopped).toContain(s.projectId);
  });
});

describe("cost (P2-15)", () => {
  /** One line in the fake agent's usage format. */
  const line = (model: string, input: number, output: number) =>
    `${JSON.stringify({ type: "usage", model, inputTokens: input, outputTokens: output })}\n`;
  const usageEvents = (s: Awaited<ReturnType<typeof setup>>) =>
    [...s.runtime.store.since(0)].filter((e) => e.type === "usage.recorded");
  const folder = (name: string): string => {
    const root = join(h.home().root, "..", `${name}-${String(Date.now())}`);
    mkdirSync(root, { recursive: true });
    return root;
  };
  /** Where Claude Code keeps an agent's sessions: its workspace path with every non-alphanumeric as -. */
  const sessions = (
    s: Awaited<ReturnType<typeof setup>>,
    root: string,
    agentId = "meera",
  ): string => {
    const dir = join(
      root,
      join(s.home.agentsDir(s.projectId), agentId).replaceAll(/[^a-zA-Z0-9]/gu, "-"),
    );
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  it("records a turn's usage once, priced, from the agent's own session transcript only", async () => {
    const root = folder("t");
    const s = await setup({ wiring: { transcriptRoots: [root] } });
    const transcript = join(sessions(s, root), "sess-a.jsonl");
    writeFileSync(
      transcript,
      line("claude-opus-5-5", 1_000_000, 0) + line("claude-opus-5-5", 0, 100_000),
    );
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", transcript, "sess-a");
    await until(() => usageEvents(s).length === 1, "usage to be recorded");
    expect(usageEvents(s)[0]).toMatchObject({
      usage: {
        model: "claude-opus-5-5",
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        usdEstimate: 6,
      },
      mode: "subscription",
      taskId: "M1-T01",
    });
    // The next stop reads only what came after.
    writeFileSync(transcript, line("claude-sonnet-5-5", 10, 10), { flag: "a" });
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", transcript, "sess-a");
    await until(() => usageEvents(s).length === 2, "the next usage");
    // Switching to another of its sessions and back never re-reads anything.
    const other = join(sessions(s, root), "sess-b.jsonl");
    writeFileSync(other, line("claude-opus-5-5", 1, 1));
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", other, "sess-b");
    await until(() => usageEvents(s).length === 3, "the other session's usage");
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", transcript, "sess-a");
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", other, "sess-b");
    await new Promise((r) => setTimeout(r, 500));
    expect(usageEvents(s)).toHaveLength(3);
    // Refused: a file not named after the session, one outside the agent's folder, one another agent claimed.
    const loose = join(root, "sess-d.jsonl");
    writeFileSync(loose, line("claude-opus-5-5", 5, 5));
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", loose, "sess-d");
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", transcript, "sess-zzz");
    const outside = join(s.home.root, "..", "sess-c.jsonl");
    writeFileSync(outside, line("claude-opus-5-5", 5, 5));
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", outside, "sess-c");
    s.runtime.store.append(
      ev("agent.hired", {
        agentId: "ravi",
        name: "Ravi",
        role: "backend-dev",
        tokenHash: mintAgentToken().tokenHash,
      }),
      { actor: "hq" },
    );
    writeFileSync(transcript, line("claude-opus-5-5", 7, 7), { flag: "a" });
    s.daemon.supervisor?.recordUsage(s.projectId, "ravi", transcript, "sess-a");
    await new Promise((r) => setTimeout(r, 500));
    expect(usageEvents(s)).toHaveLength(3);
    expect(
      [...s.runtime.store.since(0)].flatMap((e) =>
        e.type === "usage.recorded" ? [e.agentId] : [],
      ),
    ).toEqual(["meera", "meera", "meera"]);
  });

  it("pauses at the budget, refuses to resume until the limit is raised, and pauses again past it", async () => {
    const root = folder("b");
    const s = await setup({ wiring: { transcriptRoots: [root] }, billing: "api" });
    // The budget is a setting (ADR 0043): setting one narrows (no passkey); raising it needs the passkey.
    const setLimit = async (usd: number, withPasskey: boolean) => {
      const current = s.daemon.registry.settings(s.projectId);
      const res = await putSettings(
        h,
        s.daemon,
        s.projectId,
        { ...current, limits: { ...current?.limits, dailyBudgetUsd: usd } },
        withPasskey ? s.passkey : undefined,
      );
      return res.status;
    };
    expect(await setLimit(5, false)).toBe(200);
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => s.sessions.isAlive("meera"), "the agent to start");
    // Named after the session the agent started (SessionStart).
    await until(
      () => s.runtime.engine.state("agents").meera?.sessionId !== undefined,
      "the agent to report its session",
    );
    const session = s.runtime.engine.state("agents").meera?.sessionId ?? "";
    const transcript = join(sessions(s, root), `${session}.jsonl`);
    writeFileSync(transcript, line("claude-opus-5-5", 1_000_000, 100_000)); // $6
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", transcript, session);
    await until(() => s.daemon.registry.get(s.projectId).status === "paused", "the budget pause");
    const levels = [...s.runtime.store.since(0)].flatMap((e) =>
      e.type === "budget.warning" ? [e.level] : [],
    );
    expect(levels).toEqual([100]);
    const item = Object.values(s.runtime.engine.state("actions")).find((a) => a.kind === "budget");
    expect(item?.title).toMatch(/today's budget \(UTC day\) is spent/u);
    await until(async () => !(await s.sessions.isAlive("meera")), "the agent to stop");
    // Still over budget: resuming is refused.
    const refused = await h.api(s.daemon, `/api/projects/${s.projectId}/resume`, {
      method: "POST",
    });
    expect(refused.status).toBe(409);
    // Raised, resumed, and spent again past the new limit: paused again.
    expect(await setLimit(10, false)).toBe(403);
    expect(await setLimit(10, true)).toBe(200);
    const resumed = await h.api(s.daemon, `/api/projects/${s.projectId}/resume`, {
      method: "POST",
    });
    expect(resumed.status).toBe(200);
    writeFileSync(transcript, line("claude-opus-5-5", 1_000_000, 100_000), { flag: "a" }); // $12 in all
    s.daemon.supervisor?.recordUsage(s.projectId, "meera", transcript, session);
    await until(() => s.daemon.registry.get(s.projectId).status === "paused", "the second pause");
    expect(s.runtime.engine.state("costs").project?.apiUsd).toBeCloseTo(12);
  });
});

describe("rate limits and revert (P2-14)", () => {
  it("a rate limit pauses the agent until the reset, then it resumes and starts on its task", async () => {
    const s = await setup({ wiring: { watchdogMs: 150 } });
    const resetAt = new Date(Date.now() + 1_500).toISOString();
    s.daemon.supervisor?.detectRateLimit(s.projectId, "meera", "Notification", {
      message: `FAKE_RATE_LIMIT reset=${resetAt} (try again later)`,
    });
    await until(
      () => s.runtime.engine.state("agents").meera?.status === "paused",
      "the agent to pause",
    );
    expect(s.runtime.engine.state("agents").meera).toMatchObject({
      reason: "rate_limit",
      resetAt,
    });
    // Its task is untouched.
    expect(task(s.daemon, s.projectId)?.status).toBe("assigned");
    await until(
      () => [...s.runtime.store.since(0)].some((e) => e.type === "ratelimit.resumed"),
      "the agent to resume after the reset",
    );
    await until(() => s.sessions.isAlive("meera"), "the agent to start on its task again");
  });

  it("reads a limit from the turn's terminal output, with one output feed per agent", async () => {
    const feeds = new Set<(chunk: string) => void>();
    const s = await setup({
      wrapHost: (host) => ({
        ...host,
        onOutput: (agentId, fn) => {
          feeds.add(fn);
          const off = host.onOutput(agentId, fn);
          return () => {
            feeds.delete(fn);
            off();
          };
        },
      }),
    });
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    const afterStart = feeds.size; // HQ's rate-limit feed (and the terminal mirror's)
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    expect(feeds.size).toBe(afterStart); // a restart replaces the feeds, never adds one
    const resetAt = new Date(Date.now() + 60 * 60_000).toISOString();
    for (const feed of feeds) feed(`some work\nFAKE_RATE_LIMIT reset=${resetAt} (later)\n`);
    s.daemon.supervisor?.detectRateLimit(s.projectId, "meera", "Stop", {});
    await until(
      () => s.runtime.engine.state("agents").meera?.status === "paused",
      "the limit in the output to pause the agent",
    );
    expect(s.runtime.engine.state("agents").meera?.resetAt).toBe(resetAt);
  });

  it("a Notification without a limit changes nothing", async () => {
    const s = await setup();
    s.daemon.supervisor?.detectRateLimit(s.projectId, "meera", "Notification", {
      message: "Claude needs your permission to use Bash",
    });
    await new Promise((r) => setTimeout(r, 300));
    expect([...s.runtime.store.since(0)].some((e) => e.type === "ratelimit.paused")).toBe(false);
  });

  it("reverts a done task: a revert PR is opened and the task goes back to todo", async () => {
    const s = await setup();
    const item = await toReady(s);
    const early = await h.api(s.daemon, `/api/projects/${s.projectId}/tasks/M1-T01/revert`, {
      method: "POST",
    });
    expect(early.status).toBe(409); // not merged yet
    expect((await resolve(s, item.id, "approve")).status).toBe(200);
    const reverted = await h.api(s.daemon, `/api/projects/${s.projectId}/tasks/M1-T01/revert`, {
      method: "POST",
    });
    expect(reverted.status).toBe(200);
    const { revertPrNumber } = (await reverted.json()) as { revertPrNumber: number };
    expect(revertPrNumber).toBeGreaterThan(1);
    // Back to todo (the scheduler may already have assigned it again by now, so read the log).
    expect(
      [...s.runtime.store.since(0)].some(
        (e) =>
          e.type === "task.status" &&
          e.taskId === "M1-T01" &&
          e.from === "reverted" &&
          e.to === "todo",
      ),
    ).toBe(true);
    expect([...s.runtime.store.since(0)].find((e) => e.type === "task.reverted")).toMatchObject({
      taskId: "M1-T01",
      prNumber: 1,
      revertPrNumber,
    });
    // OQ-23 (ADR 0042): the revert PR waits in a merge item, and the task is held until it merges.
    const revertItem = Object.values(s.runtime.engine.state("actions")).find(
      (a) => a.kind === "merge" && a.status === "open" && a.prNumber === revertPrNumber,
    );
    expect(revertItem?.ref).toMatch(/^revert:M1-T01:[0-9a-f]{40}$/u);
    await new Promise((r) => setTimeout(r, 600));
    expect(task(s.daemon, s.projectId)).toMatchObject({ status: "todo", revertPr: revertPrNumber });
    // Paused first, so the released task is not assigned again while the test ends (no new session).
    s.daemon.registry.pause(s.projectId);
    await s.daemon.supervisor?.reconcile(s.projectId).catch(() => undefined);
    expect((await resolve(s, revertItem?.id ?? "", "approve")).status).toBe(200);
    expect(s.runtime.engine.state("pullRequests")[String(revertPrNumber)]?.state).toBe("merged");
    expect(task(s.daemon, s.projectId)?.revertPr).toBeUndefined();
  });
  it("refuses a revert merge after a push to it, and keeps the task held when declined (OQ-23, OQ-26)", async () => {
    const s2 = await setup();
    const item = await toReady(s2);
    expect((await resolve(s2, item.id, "approve")).status).toBe(200);
    const reverted = await h.api(s2.daemon, `/api/projects/${s2.projectId}/tasks/M1-T01/revert`, {
      method: "POST",
    });
    const { revertPrNumber } = (await reverted.json()) as { revertPrNumber: number };
    const revertItem = Object.values(s2.runtime.engine.state("actions")).find(
      (a) => a.kind === "merge" && a.status === "open" && a.prNumber === revertPrNumber,
    );
    const pr = s2.runtime.engine.state("pullRequests")[String(revertPrNumber)];
    // Someone really pushes to the revert PR's branch (on the remote, so the PR poller agrees), and HQ
    // records the new head: it is no longer the one the revert was opened with.
    const branch = pr?.branch ?? "revert";
    const pusher = await cloneRemote(s2.bare, join(s2.bare, "..", `pusher-${String(Date.now())}`));
    await runGit(["checkout", "--quiet", branch], { cwd: pusher });
    const pushed = await commitFile(pusher, "late.txt", "pushed after the revert was opened\n");
    await runGit(["push", "--quiet", "origin", branch], { cwd: pusher });
    s2.runtime.store.append(
      {
        type: "pr.opened",
        prNumber: revertPrNumber,
        branch,
        title: pr?.title ?? "Revert",
        headSha: pushed,
      },
      { actor: "hq" },
    );
    // Refused: by the head check (409), or by the passkey when the head moved between the challenge and
    // the decision (403). Nothing is merged.
    const refused = await resolve(s2, revertItem?.id ?? "", "approve");
    expect([403, 409]).toContain(refused.status);
    if (refused.status === 409) {
      expect(((await refused.json()) as { message: string }).message).toMatch(
        /pushed after HQ opened it/u,
      );
    }
    expect(s2.runtime.engine.state("pullRequests")[String(revertPrNumber)]?.state).toBe("open");
    expect((await resolve(s2, revertItem?.id ?? "", "deny")).status).toBe(200);
    expect(task(s2.daemon, s2.projectId)).toMatchObject({
      status: "todo",
      revertPr: revertPrNumber,
    });
    const told = Object.values(s2.runtime.engine.state("messages")).filter(
      (m) => m.toId === "lead",
    );
    expect(told.map((m) => m.body)).toContainEqual(expect.stringContaining("the task stays held"));
  });
});

describe("passkey binding and reset (ADR 0011)", () => {
  it("a confirmation covers the PR head: after a new push it no longer approves", async () => {
    const s = await setup();
    const item = await toReady(s);
    const asked = (await (
      await h.api(s.daemon, "/api/approvals/options", {
        body: { projectId: s.projectId, actionId: item.id, decision: "approve" },
      })
    ).json()) as { challengeId: string; options: Parameters<typeof s.passkey.assert>[0] };
    const pr = s.runtime.engine.state("pullRequests")[String(item.prNumber)];
    if (pr === undefined) throw new Error("no PR");
    // A new push really lands after the user saw the item (on the remote, so the PR poller agrees), and
    // HQ records the new head.
    const pusher = await cloneRemote(s.bare, join(s.bare, "..", `pusher-${String(Date.now())}`));
    await runGit(["checkout", "--quiet", pr.branch], { cwd: pusher });
    const pushed = await commitFile(pusher, "late.txt", "pushed after the item was shown\n");
    await runGit(["push", "--quiet", "origin", pr.branch], { cwd: pusher });
    s.runtime.store.append(
      ev("pr.opened", { prNumber: pr.number, branch: pr.branch, headSha: pushed }),
      { actor: "hq" },
    );
    const res = await h.api(s.daemon, `/api/projects/${s.projectId}/actions/${item.id}`, {
      body: {
        decision: "approve",
        approval: { challengeId: asked.challengeId, response: s.passkey.assert(asked.options) },
      },
    });
    expect(res.status).toBe(403);
    // And the supervisor refuses a head other than the one confirmed.
    const error: unknown = await s.daemon.supervisor
      ?.resolveMerge(s.projectId, item.id, "approve", "0".repeat(40))
      .catch((e: unknown) => e);
    expect((error as { code?: string }).code).toBe("CONFLICT");
    // Nothing was merged. (The PR poll may meanwhile see the new head and send the task back to checks,
    // which is right too.)
    expect(task(s.daemon, s.projectId)?.status).not.toBe("done");
    expect([...s.runtime.store.since(0)].some((e) => e.type === "pr.merged")).toBe(false);
  });

  it("a start refused at the last check (reset while provisioning) leaves no valid token", async () => {
    let onKill = (): void => undefined;
    const s = await setup({
      wrapHost: (host) => ({
        ...host,
        kill: async (agentId: string) => {
          onKill();
          await host.kill(agentId);
        },
      }),
    });
    // The reset lands between provisioning and the session start.
    onKill = () => {
      s.daemon.approvals.reset();
    };
    const error: unknown = await s.daemon.supervisor
      ?.startAgent(s.projectId, "meera")
      .catch((e: unknown) => e);
    expect((error as { code?: string }).code).toBe("APPROVAL_REQUIRED");
    const agent = s.runtime.engine.state("agents").meera;
    expect(agent?.status).toBe("offline");
    const provisioned = [...s.runtime.store.since(0)].filter(
      (e) => e.type === "agent.state" && e.status === "provisioning",
    );
    const minted = provisioned.at(-1);
    expect(minted?.type === "agent.state" ? minted.tokenHash : undefined).not.toBe(
      agent?.tokenHash,
    );
    expect(await s.sessions.isAlive("meera")).toBe(false);
  });

  it("reset removes passkeys before it stops agents, so none can start meanwhile", async () => {
    const seen: boolean[] = [];
    const ref: { daemon?: RunningDaemon } = {};
    const s = await setup({
      wrapHost: (host) => ({
        ...host,
        kill: async (agentId: string) => {
          if (ref.daemon !== undefined) seen.push(ref.daemon.approvals.hasPasskey());
          await host.kill(agentId);
        },
      }),
    });
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    ref.daemon = s.daemon;
    const reset = await h.api(s.daemon, "/api/passkeys/reset", { body: {} });
    expect(await reset.json()).toEqual({ reset: true, agentsStopped: true, stopFailed: false });
    expect(seen).toEqual([false]);
    expect(await s.sessions.isAlive("meera")).toBe(false);
  });
});

describe("agent sessions and recovery", () => {
  it("each start rotates the agent's token; the old one stops working", async () => {
    const s = await setup();
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    const first = s.runtime.engine.state("agents").meera?.tokenHash;
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    const second = s.runtime.engine.state("agents").meera?.tokenHash;
    expect(first).toBeDefined();
    expect(second).not.toBe(first);
  });

  it("after a daemon crash, recovery restarts the agent with work and the flow completes", async () => {
    const s = await setup();
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(
      () => (task(s.daemon, s.projectId)?.status ?? "") !== "assigned",
      "the agent to start",
    );
    // Crash: the daemon stops and the agent's session dies with it.
    await s.daemon.stop();
    await s.sessions.kill("meera");
    await until(async () => !(await s.sessions.isAlive("meera")), "the agent to die", 15_000);

    const again = await h.daemon(s.home, { port: s.port, agents: s.wiring });
    expect(await s.sessions.isAlive("meera")).toBe(true);
    await until(
      () => openMergeItem(again, s.projectId) !== undefined,
      "a merge item after recovery",
    );
    const item = openMergeItem(again, s.projectId);
    if (item === undefined) throw new Error("no merge item");
    expect(
      (await resolveAction(h, again, s.passkey, s.projectId, item.id, { decision: "approve" }))
        .status,
    ).toBe(200);
    expect(task(again, s.projectId)?.status).toBe("done");
    const events = [...again.registry.runtime(s.projectId).store.since(0)];
    expect(events.filter((e) => e.type === "pr.opened")).toHaveLength(1);
    expect(
      events.filter((e) => e.type === "agent.state" && e.restarted === true).length,
    ).toBeGreaterThanOrEqual(2);
    expect(await createLocalBareGitProvider({ bare: s.bare }).listPullRequests()).toHaveLength(1);
  });
});

describe("recovery retry", () => {
  it("a recovery that fails on start (provider unavailable) is retried by the poller until it works", async () => {
    const s = await setup();
    await s.daemon.stop(); // the agent never started: it has work and no session

    // The provider fails its first three calls, as if a crashed process still held it.
    let failures = 3;
    const wiring: AgentWiring = {
      ...s.wiring,
      forProject: (projectId, tokens) => {
        const runtime = s.wiring.forProject(projectId, tokens);
        if (runtime === undefined) return undefined;
        const listPullRequests = runtime.provider.listPullRequests.bind(runtime.provider);
        return {
          ...runtime,
          provider: {
            ...runtime.provider,
            listPullRequests: () => {
              if (failures > 0) {
                failures -= 1;
                return Promise.reject(new Error("provider briefly unavailable"));
              }
              return listPullRequests();
            },
          },
        };
      },
    };
    const again = await h.daemon(s.home, { port: s.port, agents: wiring });
    expect(failures).toBeLessThan(3); // startup recovery already failed (and started no agent)
    await until(
      () => s.sessions.isAlive("meera"),
      "the poller to retry recovery and start the agent",
    );
    await until(
      () => openMergeItem(again, s.projectId) !== undefined,
      "a merge item after the retried recovery",
    );
    const restarts = [...again.registry.runtime(s.projectId).store.since(0)].filter(
      (e) => e.type === "agent.state" && e.restarted === true,
    );
    expect(restarts).toHaveLength(1);
  });
  it("says why a project waits while its recovery keeps failing, and stops once it works (ADR 0070)", async () => {
    const s = await setup();
    await s.daemon.stop();
    let failing = true;
    const wiring: AgentWiring = {
      ...s.wiring,
      forProject: (projectId, tokens) => {
        const runtime = s.wiring.forProject(projectId, tokens);
        if (runtime === undefined) return undefined;
        const listPullRequests = runtime.provider.listPullRequests.bind(runtime.provider);
        return {
          ...runtime,
          provider: {
            ...runtime.provider,
            listPullRequests: () =>
              failing
                ? Promise.reject(
                    new HqError("NOT_FOUND", "No github.com token is connected for this project"),
                  )
                : listPullRequests(),
          },
        };
      },
    };
    const again = await h.daemon(s.home, { port: s.port, agents: wiring });
    // The first request may meet a keep-alive socket of the stopped daemon on the same port: ask again.
    const blocked = async (): Promise<string | undefined | null> => {
      try {
        const res = await h.api(again, `/api/setup/state?project=${s.projectId}`);
        return ((await res.json()) as SetupStateView).project?.blocked;
      } catch {
        return null;
      }
    };
    await until(
      async () => (await blocked()) === "No github.com token is connected for this project",
      "the state to say why the project waits",
    );
    failing = false;
    await until(async () => (await blocked()) === undefined, "the reason to clear after recovery");
  });
});

describe("review of PR #13", () => {
  it("refuses to merge a head that was pushed after the checks, even if the provider already saw it", async () => {
    const s = await setup();
    const item = await toReady(s);
    // Stop polling so HQ keeps the checked head, then push and let the provider see the new head.
    await s.daemon.supervisor?.stop();
    const workspace = join(s.home.agentsDir(s.projectId), "meera");
    // As the agent would: with the workspace's own identity (its hooks refuse any other author).
    writeFileSync(join(workspace, "src", "unchecked.txt"), "never checked\n");
    await runGit(["add", "src/unchecked.txt"], { cwd: workspace });
    await runGit(["commit", "--quiet", "-m", "Unchecked change"], { cwd: workspace });
    await runGit(["push", "--quiet", "origin", BRANCH], { cwd: workspace });
    await createLocalBareGitProvider({ bare: s.bare }).listPullRequests();
    const runtime = s.daemon.registry.runtime(s.projectId);
    const supervisorAgain = (await import("./supervisor.js")).createAgentSupervisor({
      home: s.home,
      registry: s.daemon.registry,
      wiring: s.wiring,
      logger: s.daemon.logger.port,
    });
    const error: unknown = await supervisorAgain
      .resolveMerge(s.projectId, item.id, "approve")
      .catch((e: unknown) => e);
    expect((error as { code?: string }).code).toBe("CONFLICT");
    expect((error as Error).message).toMatch(/changed after it was checked/);
    await expect(runGit(["show", "main:src/unchecked.txt"], { cwd: s.bare })).rejects.toThrow();
    expect(runtime.engine.state("actions")[item.id]?.status).toBe("open");
  });
});

describe("stopping one agent (OQ-30, ADR 0044)", () => {
  it("removes the agent from the team, returns its task to todo with the branch kept, tells the lead and hires no one", async () => {
    const killed: string[] = [];
    const s = await setup({
      wrapHost: (host) => ({
        ...host,
        kill: async (id: string) => {
          killed.push(id);
          await host.kill(id);
        },
      }),
    });
    // HQ reaches the lead after the stop (it starts it): every session ends before the folders go.
    h.defer(async () => {
      s.daemon.registry.pause(s.projectId);
      await s.daemon.supervisor?.stopAll();
    });
    s.runtime.store.append(
      ev("agent.hired", {
        agentId: "leela",
        name: "Leela",
        role: "lead",
        tokenHash: mintAgentToken().tokenHash,
      }),
      { actor: "hq" },
    );
    // A team that wants one frontend dev: stopping meera must not hire a replacement.
    s.runtime.store.appendMany(
      [
        ev("team.proposed"),
        ev("team.approved", {
          agents: [{ role: "frontend-dev", count: 1, cli: "claude", why: "Builds the UI" }],
        }),
      ],
      { actor: "user" },
    );
    const stop = (agentId: string) =>
      h.api(s.daemon, `/api/projects/${s.projectId}/agents/${agentId}/stop`, { method: "POST" });

    const res = await stop("meera");
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ id: "meera", status: "stopped", reason: "user" });
    expect(JSON.stringify(await (await stop("meera")).json())).not.toContain("tokenHash");
    const row = task(s.daemon, s.projectId);
    expect(row?.status).toBe("todo");
    expect(row?.assignee).toBeUndefined();
    expect(row?.branch).toBe(BRANCH);
    expect(killed).toContain("meera");
    const told = [...s.runtime.store.since(0)].filter(
      (e) => e.type === "message.sent" && e.toId === "lead" && e.body.includes("stopped Meera"),
    );
    expect(told).toHaveLength(1);
    // Hiring runs on every pass: the stopped agent's slot stays empty until the next approved team.
    await s.daemon.supervisor?.reconcile(s.projectId);
    const frontend = Object.values(s.runtime.engine.state("agents")).filter(
      (a) => a.role === "frontend-dev" && a.status !== "stopped",
    );
    expect(frontend).toEqual([]);
    // Again: the same row, nothing new recorded.
    const before = s.runtime.lastEventId();
    expect((await stop("meera")).status).toBe(200);
    expect(s.runtime.lastEventId()).toBe(before);
    // The lead runs the project: pausing it is the way to stop the lead.
    const lead = await stop("leela");
    expect(lead.status).toBe(409);
    expect(await lead.text()).toMatch(/Pause the project/u);
    expect((await stop("nobody")).status).toBe(404);
    // Ids are checked before any lookup: a built-in object name never reaches the projections.
    expect((await stop("constructor")).status).toBe(400);
    expect((await stop("Not_An_Id")).status).toBe(400);
    expect(s.runtime.engine.state("agents")).not.toHaveProperty("constructor");
  });
});

describe("an assigned agent left idle (ADR 0047)", () => {
  it("is started with its task when its session is gone, also on a full machine", async () => {
    // machineMax 1: the stranded agent's own assigned task already fills the machine.
    const s = await setup({ wiring: { assignedRetryMs: 200, scheduleMs: 100, machineMax: 1 } });
    h.defer(async () => {
      s.daemon.registry.pause(s.projectId);
      await s.daemon.supervisor?.stopAll();
    });
    // The assignment's nudge was lost: the agent is idle with no session, the task still assigned.
    s.runtime.store.append(ev("agent.state", { status: "idle", reason: undefined }), {
      actor: "hq",
    });
    expect(await s.sessions.isAlive("meera")).toBe(false);
    expect(task(s.daemon, s.projectId)?.status).toBe("assigned");
    await until(() => s.sessions.isAlive("meera"), "HQ to start the idle assigned agent");
    await until(
      () => task(s.daemon, s.projectId)?.status !== "assigned",
      "the agent to take up its task",
      30_000,
    );
  });

  it("is left alone while the project is paused", async () => {
    const s = await setup({ paused: true, wiring: { assignedRetryMs: 100, scheduleMs: 50 } });
    h.defer(async () => {
      await s.daemon.supervisor?.stopAll();
    });
    s.runtime.store.append(ev("agent.state", { status: "idle", reason: undefined }), {
      actor: "hq",
    });
    await new Promise((done) => setTimeout(done, 1_500));
    expect(await s.sessions.isAlive("meera")).toBe(false);
    expect(task(s.daemon, s.projectId)?.status).toBe("assigned");
  });
});

describe("Autopilot merge (OQ-37, ADR 0086)", () => {
  const autopilot = async (s: Awaited<ReturnType<typeof setup>>, autoMerge: boolean) => {
    const view = (await (
      await h.api(s.daemon, `/api/projects/${s.projectId}/settings`)
    ).json()) as { settings: { mode: string; limits: Record<string, unknown> } };
    const settings = {
      ...view.settings,
      mode: "autopilot",
      limits: { ...view.settings.limits, ...(autoMerge ? { autoMerge: true } : {}) },
    };
    const res = await putSettings(h, s.daemon, s.projectId, settings, s.passkey);
    expect(res.status).toBe(200);
  };

  it("merges a PR that passed its checks without the user, recorded as Autopilot's", async () => {
    const s = await setup();
    await autopilot(s, true);
    await s.daemon.supervisor?.startAgent(s.projectId, "meera");
    await until(() => task(s.daemon, s.projectId)?.status === "done", "Autopilot's merge");
    expect((await runGit(["show", "main:src/hello.txt"], { cwd: s.bare })).stdout).toBe("hello\n");
    const resolved = [...s.runtime.store.since(0)].flatMap((e) =>
      e.type === "action.resolved" ? [{ by: e.by, actor: e.actor }] : [],
    );
    expect(resolved).toEqual([{ by: "autopilot", actor: "hq" }]);
    const merged = [...s.runtime.store.since(0)].flatMap((e) =>
      e.type === "pr.merged" ? [e.by] : [],
    );
    expect(merged).toEqual(["auto"]);
    // No passkey was asked for the merge: the only confirmation is the settings change.
    expect(
      [...s.runtime.store.since(0)].filter((e) => e.type === "approval.confirmed"),
    ).toHaveLength(1);
  });

  it("leaves the merge to the user in Autopilot without the setting", async () => {
    const s = await setup();
    await autopilot(s, false);
    const item = await toReady(s);
    // Several polls later the item is still the user's.
    await new Promise((r) => setTimeout(r, 1500));
    expect(s.runtime.engine.state("actions")[item.id]?.status).toBe("open");
    expect(task(s.daemon, s.projectId)?.status).toBe("ready_to_merge");
  });
});
