import { createServer } from "node:net";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
import { parseEvent, type RegisterProjectResult } from "@kdsah-hq/shared";
import { passThroughGateRunner } from "../flow/pass-through-gates.js";
import { addPasskey } from "../testing/approvals-kit.js";
import { createHarness } from "../testing/harness.js";
import { namesFor } from "@kdsah-hq/core";
import { hiringStep } from "./hiring.js";
import type { AgentWiring } from "./supervisor.js";

/** P2-09: the supervisor hires the approved team and retires idle extras (ADR 0037). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/** A new agent: starts, checks in, and waits for work. */
const IDLE: FakeScriptInput = {
  version: 1,
  agent: { name: "New" },
  steps: [{ hook: "SessionStart" }, { mcp: "check_inbox" }, { hook: "Stop" }],
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });

const until = async (check: () => boolean, what: string, ms = 30_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const setup = async () => {
  const home = h.home();
  const port = await freePort();
  const base = join(home.root, "..", `hire-${String(Date.now())}`);
  const bare = await createBareRemote({ dir: base });
  const repo = await cloneRemote(bare, join(base, "repo"));
  const hosts: ReturnType<typeof createChildProcessSessionHost>[] = [];
  const wiring: AgentWiring = {
    pollMs: 150,
    scheduleMs: 150,
    forProject: (projectId, tokens) => {
      const host = createChildProcessSessionHost({
        workspaceOf: (id) => join(home.agentsDir(projectId), id),
      });
      hosts.push(host);
      return {
        adapterFor: () =>
          createFakeAgentAdapter({
            hqUrl: () => `http://127.0.0.1:${String(port)}`,
            tokenFor: (agentId) => tokens.tokenFor(agentId),
            scriptFor: () => IDLE,
            provider: { kind: "local", bare },
          }),
        sessionHost: host,
        provider: createLocalBareGitProvider({ bare }),
        remote: bare,
        billingOf: () => "subscription",
        gateRunner: passThroughGateRunner,
      };
    },
  };
  const daemon = await h.daemon(home, { port, agents: wiring });
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: repo } })
  ).json()) as RegisterProjectResult;
  await addPasskey(h, daemon);
  const runtime = daemon.registry.runtime(project.id);
  h.defer(async () => {
    // No more hiring or starts, then end every session and let Windows release the folders.
    if (daemon.registry.get(project.id).status === "active") daemon.registry.pause(project.id);
    for (const host of hosts) {
      // Every hired agent: unnamed ones take this project's names (ADR 0071), not a fixed list.
      for (const id of Object.keys(runtime.engine.state("agents"))) {
        await host.kill(id).catch(() => undefined);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  });
  return { home, daemon, runtime, projectId: project.id };
};

const approve = (agents: Record<string, unknown>[], proposalId = "hq_prop_1") =>
  parseEvent({
    type: "team.approved",
    proposalId,
    actionId: `${proposalId}_act`,
    agents: agents.map((a) => ({ count: 1, cli: "claude", why: "Builds the pages", ...a })),
    edited: false,
  });

describe("hiring (ADR 0037)", () => {
  it("waits for a sandbox mode, then hires and starts the approved team", async () => {
    const s = await setup();
    s.runtime.store.append(approve([{ role: "frontend-dev", count: 2, names: ["Asha"] }]), {
      actor: "user",
    });
    // No sandbox mode chosen: nobody is hired, and the user is told once.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(Object.keys(s.runtime.engine.state("agents"))).toEqual([]);

    writeFileSync(
      join(s.home.root, "settings.json"),
      JSON.stringify({ version: 1, sandboxMode: "lite" }),
    );
    await until(
      () =>
        Object.values(s.runtime.engine.state("agents")).filter((a) => a.status === "idle")
          .length === 2,
      "both hired agents to start and go idle",
    );
    const agents = s.runtime.engine.state("agents");
    expect(agents.asha).toMatchObject({ name: "Asha", role: "frontend-dev", sandboxMode: "lite" });
    // The unnamed one gets the first free name in this project's order (ADR 0071).
    const second = namesFor(s.runtime.projectId).find((n) => n !== "Asha") ?? "";
    expect(Object.values(agents).find((a) => a.id !== "asha")).toMatchObject({
      name: second,
      role: "frontend-dev",
    });
  });

  it("retires an idle agent the approved team no longer needs", async () => {
    const s = await setup();
    writeFileSync(
      join(s.home.root, "settings.json"),
      JSON.stringify({ version: 1, sandboxMode: "lite" }),
    );
    s.runtime.store.append(
      approve([{ role: "frontend-dev", count: 2, names: ["Asha", "Kabir"] }]),
      {
        actor: "user",
      },
    );
    await until(
      () =>
        Object.values(s.runtime.engine.state("agents")).filter((a) => a.status === "idle")
          .length === 2,
      "two agents idle",
    );
    s.runtime.store.append(approve([{ role: "frontend-dev", count: 1 }], "hq_prop_2"), {
      actor: "user",
    });
    await until(
      () => Object.values(s.runtime.engine.state("agents")).some((a) => a.status === "stopped"),
      "one agent retired",
    );
    const stopped = Object.values(s.runtime.engine.state("agents")).filter(
      (a) => a.status === "stopped",
    );
    expect(stopped).toEqual([expect.objectContaining({ id: "kabir", reason: "retired" })]);
  });

  it("reports that hires wait for a sandbox mode", async () => {
    const s = await setup();
    s.runtime.store.append(approve([{ role: "frontend-dev" }]), { actor: "user" });
    const step = hiringStep(s.runtime, s.home, []);
    expect(step).toMatchObject({ hires: [], needsSandbox: true });
  });

  it("treats an unreadable settings.json as no choice, and says why", async () => {
    const s = await setup();
    writeFileSync(join(s.home.root, "settings.json"), "{ not json");
    s.runtime.store.append(approve([{ role: "frontend-dev" }]), { actor: "user" });
    const step = hiringStep(s.runtime, s.home, []);
    expect(step).toMatchObject({ hires: [], needsSandbox: true });
    expect(step.settingsError).toBeDefined();
  });
});
