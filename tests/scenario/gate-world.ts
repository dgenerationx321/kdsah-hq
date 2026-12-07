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
import { createChildProcessSessionHost } from "@kdsah-hq/adapters-agent/testing";
import { runGit } from "@kdsah-hq/adapters-git";
import {
  cloneRemote,
  createBareRemote,
  createLocalBareGitProvider,
} from "@kdsah-hq/adapters-git/testing";
import { createTestAuthenticator, type TestAuthenticator } from "@kdsah-hq/daemon/testing";
import { DaemonJsonSchema, type DaemonJson } from "@kdsah-hq/shared";
import {
  assertDbResumedCorrectly,
  countRestarts,
  seedAgentAndTask,
  SNAPSHOT_EVERY,
} from "./gate-checks.js";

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

/** The daemon exited before it was ready, e.g. its port was taken between choosing and listening. */
class DaemonExitedEarly extends Error {}

const hasExited = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null;

/** Resolves when the child has exited, at once if it already has. */
const exitOf = (child: ChildProcess): Promise<void> =>
  hasExited(child)
    ? Promise.resolve()
    : new Promise<void>((done) =>
        child.once("exit", () => {
          done();
        }),
      );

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
  let port = await freePort();
  const configPath = join(dir, "daemon-config.json");
  const daemonLog = join(dir, "daemon.log");
  let daemon: ChildProcess | undefined;
  let projectId = "";
  let passkey: TestAuthenticator | undefined;
  let agentEnv: Record<string, string> = {};

  const writeConfig = (env: Record<string, string>): void => {
    agentEnv = env;
    writeFileSync(
      configPath,
      JSON.stringify({
        port,
        bare,
        pollMs: 200,
        snapshotEvery: SNAPSHOT_EVERY,
        agentEnv,
        scripts: { meera: GATE_SCRIPT },
      }),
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
  const dbPath = (): string => join(home, "projects", projectId, "project.db");
  const log = (): string => (existsSync(daemonLog) ? readFileSync(daemonLog, "utf8") : "");
  // The daemon's own liveness rules (boot time, the agent's exit marker): a pid reused by an unrelated
  // process is never taken for the agent, nor killed.
  const sessions = createChildProcessSessionHost({ workspaceOf: () => workspace() });

  const startDaemonOnce = async (): Promise<void> => {
    const out = openSync(daemonLog, "a");
    const child = spawn(process.execPath, [DAEMON, configPath], {
      env: { ...process.env, KDSAH_HQ_HOME: home, KDSAH_HQ_BROWSER: "none" },
      stdio: ["ignore", out, out],
      windowsHide: true,
    });
    closeSync(out);
    daemon = child;
    await waitFor(
      async () => {
        if (hasExited(child)) {
          daemon = undefined;
          throw new DaemonExitedEarly(`The daemon exited during start:\n${log()}`);
        }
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
  };

  const hardKillDaemon = async (): Promise<void> => {
    const child = daemon;
    if (child?.pid === undefined) return;
    const exited = exitOf(child);
    child.kill("SIGKILL");
    await exited;
    daemon = undefined;
  };

  const world = {
    dir,
    home,
    bare,
    repo,
    get port() {
      return port;
    },
    get projectId() {
      return projectId;
    },
    writeConfig,
    workspace,
    api,
    log,

    /**
     * Starts the daemon process. Before any agent exists (`newPortOnRace`), a daemon that exits during
     * start (its port was taken in the meantime) is retried on a new port; later the port stays
     * fixed, because running agents know it.
     */
    async startDaemon(options: { newPortOnRace?: boolean } = {}): Promise<void> {
      for (let attempt = 1; ; attempt += 1) {
        try {
          await startDaemonOnce();
          return;
        } catch (error) {
          const retry =
            error instanceof DaemonExitedEarly && options.newPortOnRace === true && attempt < 3;
          if (!retry) throw error;
          port = await freePort();
          writeConfig(agentEnv);
        }
      }
    },

    /** SIGKILL on POSIX, TerminateProcess on Windows: no cleanup runs, like a crash. */
    hardKillDaemon,

    /** Graceful shutdown through the API; a hard kill if the request fails or the exit hangs. */
    async stopDaemon(): Promise<void> {
      const child = daemon;
      if (child === undefined) return;
      const exited = exitOf(child);
      const asked = await api("/api/daemon/shutdown", {}).then(
        (r) => r.status < 300,
        () => false,
      );
      const stopped =
        asked && (await Promise.race([exited.then(() => true), sleep(30_000).then(() => false)]));
      if (!stopped) {
        await hardKillDaemon();
        return;
      }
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
            env: { ...process.env, KDSAH_HQ_HOME: home, KDSAH_HQ_BROWSER: "none" },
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
      await world.startDaemon({ newPortOnRace: true });
      const opened = await world.cli([]);
      expect(opened.err).toBe("");
      expect(opened.code).toBe(0);
      const match = /project ([a-z0-9-]+-[0-9a-f]{6})/.exec(opened.out);
      projectId = match?.[1] ?? "";
      expect(projectId).not.toBe("");
      // The user adds a passkey before any agent exists; agents start only after that (ADR 0011).
      const auth = createTestAuthenticator({ origin: `http://localhost:${String(port)}` });
      const creation = (await api("/api/passkeys/options", {})).json as {
        registrationId: string;
        options: Parameters<TestAuthenticator["register"]>[0];
      };
      const registered = await api("/api/passkeys", {
        registrationId: creation.registrationId,
        name: "Gate passkey",
        response: auth.register(creation.options),
      });
      expect(registered.status).toBe(201);
      passkey = auth;
      await world.stopDaemon();
      seedAgentAndTask(dbPath(), BRANCH);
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

    /** Approves the merge item with the passkey (every approval point needs one, ADR 0011). */
    async approve(actionId: string): Promise<number> {
      if (passkey === undefined) throw new Error("no passkey registered");
      const { challengeId, options } = (
        await api("/api/approvals/options", { projectId, actionId, decision: "approve" })
      ).json as { challengeId: string; options: Parameters<TestAuthenticator["assert"]>[0] };
      return (
        await api(`/api/projects/${projectId}/actions/${actionId}`, {
          decision: "approve",
          approval: { challengeId, response: passkey.assert(options) },
        })
      ).status;
    },

    paused: (point: string): boolean =>
      existsSync(join(workspace(), ".fake-agent", `paused-${point}`)),

    release(point: string): void {
      rmSync(join(workspace(), ".fake-agent", `paused-${point}`), { force: true });
    },

    agentAlive: (): Promise<boolean> => sessions.isAlive("meera"),

    /** Kills the agent's session and waits until it has really exited. */
    killAgent: (): Promise<void> => sessions.kill("meera"),

    /**
     * The gate's definition of "resumes correctly" (phase-0.md §1): the PR merged on the provider and
     * the file on `main`, then the database checks on the stopped daemon's `project.db`.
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
      assertDbResumedCorrectly(dbPath());
    },

    restarts: (): number => countRestarts(dbPath()),

    async cleanup(): Promise<void> {
      if (projectId !== "") await world.killAgent().catch(() => undefined);
      await hardKillDaemon().catch(() => undefined);
      await sleep(500);
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
  return world;
};

export type GateWorld = Awaited<ReturnType<typeof createGateWorld>>;
