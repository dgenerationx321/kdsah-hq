import { execFile, spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect } from "vitest";
import {
  createEventStore,
  createProjectionEngine,
  PHASE0_PROJECTIONS,
  replayFromZero,
} from "@kdsah-hq/core";
import { runGit } from "@kdsah-hq/adapters-git";
import {
  cloneRemote,
  createBareRemote,
  createLocalBareGitProvider,
} from "@kdsah-hq/adapters-git/testing";
import { createSqliteProjectionSink, mintAgentToken, openProjectDb } from "@kdsah-hq/daemon";
import { DaemonJsonSchema, parseEvent, type DaemonJson, type HqEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";

const repoRoot = resolve(import.meta.dirname, "../..");
const DAEMON = join(repoRoot, "packages/daemon/dist/testing/main-fake.js");
const CLI = join(repoRoot, "packages/cli/dist/bin.js");
for (const file of [DAEMON, CLI]) {
  if (!existsSync(file)) throw new Error(`Build first: ${file} is missing (run pnpm build)`);
}

export const BRANCH = "meera/M1-T01-add-greeting";

/** The Phase 0 task as the fake agent does it, with pause points where the scenarios break things. */
export const GATE_SCRIPT = {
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
    { pause_point: "pr-opened" },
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
    { wait_for: { pr_state: "merged", timeoutMs: 240_000 } },
    { hook: "SessionEnd" },
  ],
} as const;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export const waitFor = async (
  check: () => boolean | Promise<boolean>,
  what: string,
  ms = 90_000,
): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
};

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        done(typeof address === "object" && address !== null ? address.port : 0);
      });
    });
  });

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

/**
 * One isolated world for a gate scenario: a bare remote, the user's clone, a home folder, a real
 * daemon process (the test-only fake-wired entry) and the real CLI. Everything is torn down by
 * `cleanup()`, including detached agent processes.
 */
export const createGateWorld = async (name: string) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `kdsah-gate-${name}-`)));
  const home = join(dir, "home");
  const bare = await createBareRemote({ dir: join(dir, "git") });
  const repo = await cloneRemote(bare, join(dir, "user repo"));
  const port = await freePort();
  const configPath = join(dir, "daemon-config.json");
  const daemonLog = join(dir, "daemon.log");
  let daemon: ChildProcess | undefined;
  let projectId = "";

  const writeConfig = (agentEnv: Record<string, string>): void => {
    writeFileSync(
      configPath,
      JSON.stringify({ port, bare, pollMs: 200, agentEnv, scripts: { meera: GATE_SCRIPT } }),
    );
  };
  writeConfig({});

  const daemonInfo = (): DaemonJson | undefined => {
    try {
      return DaemonJsonSchema.parse(JSON.parse(readFileSync(join(home, "daemon.json"), "utf8")));
    } catch {
      return undefined;
    }
  };

  const api = async (path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
    const info = daemonInfo();
    if (info === undefined) throw new Error("daemon not running");
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${info.localToken}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      json: text === "" ? undefined : (JSON.parse(text) as unknown),
    };
  };

  const workspace = (): string => join(home, "projects", projectId, "agents", "meera");
  const agentPid = (): number | undefined => {
    try {
      return (
        JSON.parse(readFileSync(join(workspace(), ".fake-agent", "pid"), "utf8")) as { pid: number }
      ).pid;
    } catch {
      return undefined;
    }
  };

  const world = {
    dir,
    home,
    bare,
    repo,
    port,
    get projectId() {
      return projectId;
    },
    writeConfig,
    workspace,
    api,

    async startDaemon(): Promise<void> {
      const log = openSync(daemonLog, "a");
      const child = spawn(process.execPath, [DAEMON, configPath], {
        env: { ...process.env, KDSAH_HQ_HOME: home },
        stdio: ["ignore", log, log],
        windowsHide: true,
      });
      closeSync(log);
      daemon = child;
      await waitFor(
        async () => {
          const info = daemonInfo();
          if (info?.pid !== child.pid) return false;
          try {
            return (await api("/api/projects")).status === 200;
          } catch {
            return false;
          }
        },
        "the daemon to start",
        30_000,
      );
    },

    /** SIGKILL on POSIX, TerminateProcess on Windows: no cleanup runs, like a crash. */
    async hardKillDaemon(): Promise<void> {
      const child = daemon;
      if (child?.pid === undefined) return;
      const exited = new Promise<void>((done) =>
        child.once("exit", () => {
          done();
        }),
      );
      child.kill("SIGKILL");
      await exited;
      daemon = undefined;
    },

    async stopDaemon(): Promise<void> {
      const child = daemon;
      if (child === undefined) return;
      const exited = new Promise<void>((done) =>
        child.once("exit", () => {
          done();
        }),
      );
      await api("/api/daemon/shutdown", {});
      await exited;
      daemon = undefined;
    },

    /** Runs the real CLI in the user's repo. */
    cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
      return new Promise((done) => {
        execFile(
          process.execPath,
          [CLI, ...args],
          {
            cwd: repo,
            env: { ...process.env, KDSAH_HQ_HOME: home },
            timeout: 60_000,
            windowsHide: true,
          },
          (error, stdout, stderr) => {
            done({
              code: error === null ? 0 : typeof error.code === "number" ? error.code : 1,
              out: stdout,
              err: stderr,
            });
          },
        );
      });
    },

    /** Register the repo with the real CLI, then (daemon stopped) seed the hired agent and its task. */
    async registerAndSeed(): Promise<void> {
      await world.startDaemon();
      const opened = await world.cli([]);
      expect(opened.err).toBe("");
      expect(opened.code).toBe(0);
      const match = /project ([a-z0-9-]+-[0-9a-f]{6})/.exec(opened.out);
      projectId = match?.[1] ?? "";
      expect(projectId).not.toBe("");
      await world.stopDaemon();

      // No scheduler or lead in Phase 0 (OQ-1): the agent and its assigned task are seeded as events.
      const db = openProjectDb(join(home, "projects", projectId, "project.db"));
      try {
        const engine = createProjectionEngine({
          storage: db.storage,
          registrations: PHASE0_PROJECTIONS,
          sink: createSqliteProjectionSink(db.db),
        });
        engine.rebuild();
        const store = createEventStore({
          storage: db.storage,
          clock: { now: () => new Date() },
          participants: [engine.participant],
        });
        store.appendMany(
          [
            ev("agent.hired", { tokenHash: mintAgentToken().tokenHash }),
            ev("task.created"),
            ev("task.assigned", { branch: BRANCH }),
          ],
          { actor: "hq" },
        );
      } finally {
        db.close();
      }
    },

    snapshot: async () =>
      (await api(`/api/projects/${projectId}/snapshot`)).json as {
        tasks: Record<string, { status: string }>;
        actions: Record<string, { id: string; kind: string; status: string }>;
      },

    async openMergeItem(): Promise<string | undefined> {
      const snapshot = await world.snapshot();
      return Object.values(snapshot.actions).find((a) => a.kind === "merge" && a.status === "open")
        ?.id;
    },

    async approve(actionId: string): Promise<number> {
      return (await api(`/api/projects/${projectId}/actions/${actionId}`, { decision: "approve" }))
        .status;
    },

    paused: (point: string): boolean =>
      existsSync(join(workspace(), ".fake-agent", `paused-${point}`)),

    release(point: string): void {
      rmSync(join(workspace(), ".fake-agent", `paused-${point}`), { force: true });
    },

    agentAlive: (): boolean => {
      const pid = agentPid();
      return pid !== undefined && isAlive(pid);
    },

    async killAgent(): Promise<void> {
      const pid = agentPid();
      if (pid === undefined || !isAlive(pid)) return;
      process.kill(pid);
      await waitFor(() => !isAlive(pid), "the agent to die", 15_000);
    },

    /**
     * The gate's definition of "resumes correctly" (phase-0.md §1), checked on the stopped daemon's
     * database: done and merged, no duplicate facts, snapshot + tail equals a full replay, and every
     * transition legal (the replay applies the §2.1 rules and throws on an illegal one).
     */
    async assertResumedCorrectly(): Promise<void> {
      const pr = (await createLocalBareGitProvider({ bare }).listPullRequests()).find(
        (p) => p.branch === BRANCH,
      );
      expect(pr?.state).toBe("merged");
      expect((await runGit(["show", "main:src/hello.txt"], { cwd: bare })).stdout).toBe(
        "hello from M1-T01\n",
      );
      await world.stopDaemon();

      const db = openProjectDb(join(home, "projects", projectId, "project.db"));
      try {
        const engine = createProjectionEngine({
          storage: db.storage,
          registrations: PHASE0_PROJECTIONS,
        });
        engine.rebuild();
        const store = createEventStore({ storage: db.storage, clock: { now: () => new Date() } });
        const events = [...store.since(0)];
        const count = (type: string): number => events.filter((e) => e.type === type).length;
        expect(engine.state("tasks")["M1-T01"]?.status).toBe("done");
        expect(count("pr.opened")).toBe(1);
        expect(count("pr.merged")).toBe(1);
        expect(count("task.assigned")).toBe(1);
        const replayed = replayFromZero(PHASE0_PROJECTIONS, events);
        for (const name of ["tasks", "agents", "pullRequests", "actions"] as const) {
          expect(engine.state(name)).toEqual(replayed[name]);
        }
        expect(Object.values(engine.state("actions")).every((a) => a.status === "resolved")).toBe(
          true,
        );
        const tableStatus = db.sqlite.prepare("SELECT status FROM tasks WHERE id = 'M1-T01'").get();
        expect(tableStatus).toEqual({ status: "done" });
      } finally {
        db.close();
      }
    },

    restarts: (): number => {
      const db = openProjectDb(join(home, "projects", projectId, "project.db"));
      try {
        const store = createEventStore({ storage: db.storage, clock: { now: () => new Date() } });
        return [...store.since(0, { types: ["agent.state"] })].filter(
          (e) => e.type === "agent.state" && e.restarted === true,
        ).length;
      } finally {
        db.close();
      }
    },

    log: (): string => (existsSync(daemonLog) ? readFileSync(daemonLog, "utf8") : ""),

    async cleanup(): Promise<void> {
      await world.killAgent().catch(() => undefined);
      if (daemon !== undefined) await world.hardKillDaemon().catch(() => undefined);
      await sleep(500);
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
  return world;
};

export type GateWorld = Awaited<ReturnType<typeof createGateWorld>>;
