import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  parseEvent,
  type HqEvent,
  type RegisterProjectResult,
  type RoleId,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { mintAgentToken } from "../agents/tokens.js";
import type { RunningDaemon, StartDaemonOptions } from "../lifecycle/daemon.js";
import { addPasskey, resolveAction } from "./approvals-kit.js";
import type { createHarness } from "./harness.js";

type Harness = ReturnType<typeof createHarness>;

export const fixtureEvent = (
  type: keyof typeof EVENT_FIXTURES,
  overrides: Record<string, unknown> = {},
): HqEvent => parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

/**
 * A daemon with one project and agents hired with known tokens: meera (frontend-dev), ravi
 * (backend-dev) and leela (lead); task M1-T01 is assigned to meera. Test-only.
 */
export const createAgentWorld = async (h: Harness, options: Partial<StartDaemonOptions> = {}) => {
  const home = h.home();
  const daemon = await h.daemon(home, options);
  // The user adds a passkey before any agent exists (ADR 0011).
  const passkey = await addPasskey(h, daemon);
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: await h.repo("app") } })
  ).json()) as RegisterProjectResult;
  const runtime = daemon.registry.runtime(project.id);
  const hire = (agentId: string, role: RoleId): string => {
    const { token, tokenHash } = mintAgentToken();
    runtime.store.append(fixtureEvent("agent.hired", { agentId, name: agentId, role, tokenHash }), {
      actor: "hq",
    });
    return token;
  };
  const tokens = {
    meera: hire("meera", "frontend-dev"),
    ravi: hire("ravi", "backend-dev"),
    lead: hire("leela", "lead"),
  };
  runtime.store.appendMany([fixtureEvent("task.created"), fixtureEvent("task.assigned")], {
    actor: "hq",
  });

  const hook = (agentId: string, event: string, token: string, body: unknown = {}) =>
    fetch(`${daemon.url}/hooks/${agentId}/${event}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const mcp = async (token: string): Promise<Client> => {
    const client = new Client({ name: "test-agent", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${daemon.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    h.defer(() => client.close());
    return client;
  };

  /** An agent's workspace folder (where its CLI runs). */
  const workspaceOf = (agentId: string): string => join(home.agentsDir(project.id), agentId);

  /** Resolves an Inbox item with the passkey (every approval point needs one). */
  const resolve = (actionId: string, body: Parameters<typeof resolveAction>[5]) =>
    resolveAction(h, daemon, passkey, project.id, actionId, body);

  return { daemon, home, project, runtime, tokens, hook, mcp, hire, workspaceOf, passkey, resolve };
};

export type AgentWorld = Awaited<ReturnType<typeof createAgentWorld>>;

/** The text of an MCP tool result. */
export const resultText = (result: unknown): string =>
  (result as { content: { type: string; text: string }[] }).content.map((c) => c.text).join("\n");

/** The JSON a successful MCP tool returned (the test names the shape it expects). */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- test-only typed read
export const resultJson = <T>(result: unknown): T => JSON.parse(resultText(result)) as T;

export type { RunningDaemon };
