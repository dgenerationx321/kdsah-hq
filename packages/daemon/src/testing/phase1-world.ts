import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  createChildProcessSessionHost,
  createFakeAgentAdapter,
  FAKE_DIR,
  type FakeScriptInput,
} from "@kdsah-hq/adapters-agent/testing";
import {
  cloneRemote,
  createBareRemote,
  createLocalBareGitProvider,
} from "@kdsah-hq/adapters-git/testing";
import {
  parseEvent,
  type ActionRow,
  type Clock,
  type HqEvent,
  type RegisterProjectResult,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { mintAgentToken } from "../agents/tokens.js";
import { passThroughGateRunner } from "../flow/pass-through-gates.js";
import { createLiteSandbox } from "../sandbox/lite/adapter.js";
import { addPasskey, resolveAction } from "./approvals-kit.js";
import type { createHarness } from "./harness.js";

type Harness = ReturnType<typeof createHarness>;

const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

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

export const until = async (
  check: () => boolean | Promise<boolean>,
  what: string,
  ms = 60_000,
): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
};

export interface Phase1Agent {
  id: string;
  role: "frontend-dev" | "backend-dev" | "lead";
  task?: { id: string; files: string[]; branch: string; status?: "assigned" | "in_progress" };
}

/**
 * The Phase 1 gate world (P1-16, test-only): a real daemon whose agents are fake agents in real
 * processes, running in Lite mode with the real HQ proxy and the real git hooks in their clones, against
 * a local bare remote; the clock can be moved (grant expiry), and the user approves with a passkey.
 */
export const createPhase1World = async (
  h: Harness,
  agents: Phase1Agent[],
  scripts: Record<string, FakeScriptInput>,
  /** Extra session environment for the fake agents (e.g. KDSAH_FAKE_PAUSE). */
  agentEnv: Record<string, string> = {},
) => {
  const home = h.home();
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const base = join(home.root, "..", `p1gate-${String(Date.now())}`);
  const bare = await createBareRemote({ dir: base });
  const repo = await cloneRemote(bare, join(base, "repo"));
  let offsetMs = 0;
  const clock: Clock = { now: () => new Date(Date.now() + offsetMs) };
  let projectId = "";

  const daemon = await h.daemon(home, {
    port,
    clock,
    grantSweepMs: 60_000, // the test sweeps itself after moving the clock
    agents: (ctx) => ({
      pollMs: 200,
      forProject: (id, tokens) => {
        const lite = createLiteSandbox({
          projectId: id,
          allowlistFor: (agentId) => ctx.network.allowlistFor(id, agentId),
          record: (event) => {
            ctx.registry.runtime(id).store.append(event, { actor: "hq" });
          },
          hqUrl: () => url,
        });
        const adapter = createFakeAgentAdapter({
          hqUrl: () => url,
          tokenFor: (agentId) => tokens.tokenFor(agentId),
          scriptFor: (agent) => {
            const script = scripts[agent.id];
            if (script === undefined) throw new Error(`No script for ${agent.id}`);
            return script;
          },
          provider: { kind: "local", bare },
        });
        return {
          adapterFor: () => adapter,
          sandboxFor: () => lite,
          sessionHost: createChildProcessSessionHost({
            workspaceOf: (agentId) => join(home.agentsDir(id), agentId),
          }),
          provider: createLocalBareGitProvider({ bare }),
          remote: bare,
          gateRunner: passThroughGateRunner,
          sessionEnv: agentEnv,
        };
      },
    }),
  });
  const passkey = await addPasskey(h, daemon);
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: repo } })
  ).json()) as RegisterProjectResult;
  projectId = project.id;
  const runtime = daemon.registry.runtime(projectId);
  for (const agent of agents) {
    runtime.store.append(
      ev("agent.hired", {
        agentId: agent.id,
        name: agent.id,
        role: agent.role,
        tokenHash: mintAgentToken().tokenHash,
      }),
      { actor: "hq" },
    );
    if (agent.task !== undefined) {
      runtime.store.appendMany(
        [
          ev("task.created", {
            taskId: agent.task.id,
            title: `Task ${agent.task.id}`,
            role: agent.role,
            files: agent.task.files,
          }),
          ev("task.assigned", {
            taskId: agent.task.id,
            agentId: agent.id,
            branch: agent.task.branch,
          }),
          ...(agent.task.status === "in_progress"
            ? [ev("task.status", { taskId: agent.task.id, from: "assigned", to: "in_progress" })]
            : []),
        ],
        { actor: "hq" },
      );
    }
  }

  const workspaceOf = (agentId: string): string => join(home.agentsDir(projectId), agentId);
  /** The fake agent's own log (one JSON object per line). */
  const agentLog = (agentId: string): Record<string, unknown>[] => {
    const file = join(workspaceOf(agentId), FAKE_DIR, "output.log");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  };
  const finished = (agentId: string): "done" | "failed" | undefined => {
    const last = agentLog(agentId).find((l) => l.action === "done" || l.action === "failed");
    return last === undefined ? undefined : (last.action as "done" | "failed");
  };

  return {
    daemon,
    home,
    bare,
    projectId,
    runtime,
    workspaceOf,
    agentLog,
    start: (agentId: string) => daemon.supervisor?.startAgent(projectId, agentId),
    /** Waits for the agent's script to end; fails with the agent's own reason if it did not finish. */
    async finish(agentId: string): Promise<void> {
      await until(
        () => finished(agentId) !== undefined,
        `${agentId}'s script to end`,
        90_000,
      ).catch((error: unknown) => {
        const file = join(workspaceOf(agentId), FAKE_DIR, "output.log");
        const tail = existsSync(file) ? readFileSync(file, "utf8").slice(-2000) : "(no output)";
        throw new Error(`${String(error)}\n--- ${agentId}'s output ---\n${tail}`);
      });
      if (finished(agentId) === "failed") {
        const reason = agentLog(agentId).find((l) => l.action === "failed")?.error;
        throw new Error(`${agentId} failed: ${String(reason)}`);
      }
    },
    paused: (agentId: string, point: string): boolean =>
      existsSync(join(workspaceOf(agentId), FAKE_DIR, `paused-${point}`)),
    release(agentId: string, point: string): void {
      rmSync(join(workspaceOf(agentId), FAKE_DIR, `paused-${point}`), { force: true });
    },
    events: <T extends HqEvent["type"]>(type: T): Extract<HqEvent, { type: T }>[] =>
      Array.from(runtime.store.since(0, { types: [type] })).filter(
        (e) => e.type === type,
      ) as unknown as Extract<HqEvent, { type: T }>[],
    openAction: (kind: ActionRow["kind"]): ActionRow | undefined =>
      Object.values(runtime.engine.state("actions")).find(
        (a) => a.kind === kind && a.status === "open",
      ),
    resolve: (actionId: string, body: Parameters<typeof resolveAction>[5]) =>
      resolveAction(h, daemon, passkey, projectId, actionId, body),
    /** Moves HQ's clock (grants with an expiry end when it passes). */
    advance(ms: number): void {
      offsetMs += ms;
    },
  };
};

export type Phase1World = Awaited<ReturnType<typeof createPhase1World>>;
