import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  createChildProcessSessionHost,
  createFakeAgentAdapter,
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
  type HqEvent,
  type RegisterProjectResult,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { mintAgentToken } from "../agents/tokens.js";
import type { ProjectRuntime } from "../projects/runtime.js";
import { passThroughGateRunner } from "../flow/pass-through-gates.js";
import { addPasskey, putSettings, resolveAction } from "./approvals-kit.js";
import type { createHarness } from "./harness.js";
import { until } from "./phase1-world.js";

type Harness = ReturnType<typeof createHarness>;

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

/**
 * The Phase 2 flow world (P2-16, test-only): a real daemon whose agents are fake agents in real processes,
 * one script per role, against a local bare remote. Only the lead exists at first (hired here until the
 * spec flow, P2-06, hires it); everyone else comes from the team the lead proposes. The user approves
 * with a passkey.
 */
export const createPhase2World = async (
  h: Harness,
  /** One script per role, or a function choosing it from the project's state when the agent starts. */
  scripts: Partial<
    Record<string, FakeScriptInput | ((runtime: ProjectRuntime) => FakeScriptInput)>
  >,
  options: {
    mode?: "copilot" | "autopilot";
    maxAgents?: number;
    /** Hire the lead here (default); false: HQ hires it once the project has an input (P2-06). */
    hireLead?: boolean;
    /** The supervisor's PR poll and scheduler intervals (default 200 ms each: fast tests). */
    pollMs?: number;
    scheduleMs?: number;
  } = {},
) => {
  const home = h.home();
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const base = join(home.root, "..", `p2flow-${String(Date.now())}`);
  const bare = await createBareRemote({ dir: base });
  const repo = await cloneRemote(bare, join(base, "repo"));
  const hosts: ReturnType<typeof createChildProcessSessionHost>[] = [];

  const daemon = await h.daemon(home, {
    port,
    agents: {
      pollMs: options.pollMs ?? 200,
      scheduleMs: options.scheduleMs ?? 200,
      machineMax: 8,
      forProject: (id, tokens) => {
        const host = createChildProcessSessionHost({
          workspaceOf: (agentId) => join(home.agentsDir(id), agentId),
        });
        hosts.push(host);
        return {
          adapterFor: () =>
            createFakeAgentAdapter({
              hqUrl: () => url,
              tokenFor: (agentId) => tokens.tokenFor(agentId),
              scriptFor: (agent) => {
                const script = scripts[agent.role];
                if (script === undefined) throw new Error(`No script for role ${agent.role}`);
                return typeof script === "function" ? script(daemon.registry.runtime(id)) : script;
              },
              provider: { kind: "local", bare },
            }),
          sessionHost: host,
          provider: createLocalBareGitProvider({ bare }),
          remote: bare,
          billingOf: () => "subscription",
          gateRunner: passThroughGateRunner,
        };
      },
    },
  });
  const passkey = await addPasskey(h, daemon);
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: repo } })
  ).json()) as RegisterProjectResult;
  const projectId = project.id;
  const runtime = daemon.registry.runtime(projectId);
  // Where hired agents run on this machine (ADR 0037).
  writeFileSync(
    join(home.root, "settings.json"),
    JSON.stringify({ version: 1, sandboxMode: "lite" }),
  );
  if (options.mode !== undefined || options.maxAgents !== undefined) {
    // The user's settings (ADR 0043): Autopilot and its limits widen what HQ may do, so the change is
    // confirmed with the passkey, as in the product.
    const current = daemon.registry.settings(projectId);
    if (current === undefined) throw new Error("the project has no settings");
    const res = await putSettings(
      h,
      daemon,
      projectId,
      {
        ...current,
        ...(options.mode === undefined ? {} : { mode: options.mode }),
        limits: {
          ...current.limits,
          ...(options.maxAgents === undefined ? {} : { maxAgents: options.maxAgents }),
        },
      },
      passkey,
    );
    if (res.status !== 200) throw new Error(`settings change failed: ${await res.text()}`);
  }
  if (options.hireLead !== false) {
    runtime.store.append(
      parseEvent({
        ...EVENT_FIXTURES["agent.hired"],
        agentId: "leela",
        name: "Leela",
        role: "lead",
        tokenHash: mintAgentToken().tokenHash,
      }),
      { actor: "hq" },
    );
  }
  h.defer(async () => {
    if (daemon.registry.get(projectId).status === "active") daemon.registry.pause(projectId);
    // Let work already queued for the project (a lead started for its milestone review, a merge) finish,
    // so no clone or session is still starting when the folders are removed (Windows locks them).
    await daemon.supervisor?.reconcile(projectId).catch(() => undefined);
    const ids = Object.keys(runtime.engine.state("agents"));
    for (const host of hosts) {
      for (const id of ids) await host.kill(id).catch(() => undefined);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  });

  const actions = (kind?: ActionRow["kind"]): ActionRow[] =>
    Object.values(runtime.engine.state("actions")).filter(
      (a) => kind === undefined || a.kind === kind,
    );

  return {
    daemon,
    home,
    /** The project's remote (a local bare repository). */
    bare,
    projectId,
    runtime,
    /** Starts the lead's session (the spec flow does this once it exists, P2-06). */
    startLead: (prompt?: string) => {
      const lead = Object.values(runtime.engine.state("agents")).find(
        (a) => a.role === "lead" && a.status !== "stopped",
      );
      if (lead === undefined || daemon.supervisor === undefined) {
        throw new Error("No lead to start (or no agents run here)");
      }
      return daemon.supervisor.startAgent(projectId, lead.id, prompt);
    },
    /** The user's documents (`POST /api/projects/:id/prd`, ADR 0039). */
    upload: (documents: { name: string; kind: "markdown" | "paste" | "pdf"; content: string }[]) =>
      h.api(daemon, `/api/projects/${projectId}/prd`, { body: { documents } }),
    actions,
    openAction: (kind: ActionRow["kind"]): ActionRow | undefined =>
      actions(kind).find((a) => a.status === "open"),
    resolve: (actionId: string, body: Parameters<typeof resolveAction>[5]) =>
      resolveAction(h, daemon, passkey, projectId, actionId, body),
    events: <T extends HqEvent["type"]>(type: T): Extract<HqEvent, { type: T }>[] =>
      Array.from(runtime.store.since(0, { types: [type] })).filter(
        (e) => e.type === type,
      ) as unknown as Extract<HqEvent, { type: T }>[],
    until,
  };
};

export type Phase2World = Awaited<ReturnType<typeof createPhase2World>>;
