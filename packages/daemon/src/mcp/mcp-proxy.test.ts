import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mcpProxyBin, writeTokenFile } from "@kdsah-hq/adapters-agent";
import { createAgentWorld } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/** The stdio Team MCP proxy (ADR 0016) against the real daemon: identity comes from the token file. */
describe("Team MCP proxy", () => {
  const connect = async (url: string, tokenFile: string) => {
    const client = new Client({ name: "codex-like", version: "0.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [mcpProxyBin(), url, tokenFile],
      }),
    );
    h.defer(() => client.close());
    return client;
  };

  it("relays the Team MCP tools and calls them as the agent the token belongs to", async () => {
    const w = await createAgentWorld(h);
    const workspace = w.workspaceOf("meera");
    mkdirSync(join(workspace, ".git"), { recursive: true });
    const client = await connect(w.daemon.url, writeTokenFile(workspace, w.tokens.meera));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("get_my_task");
    const result = await client.callTool({ name: "get_my_task", arguments: {} });
    expect(JSON.stringify(result.content)).toContain("M1-T01");
  });

  it("is refused with a token that belongs to no agent", async () => {
    const w = await createAgentWorld(h);
    const workspace = w.workspaceOf("meera");
    mkdirSync(join(workspace, ".git"), { recursive: true });
    const tokenFile = writeTokenFile(workspace, "x".repeat(43));
    await expect(connect(w.daemon.url, tokenFile)).rejects.toThrow(/KDSah-HQ cannot be reached/);
  });

  it("exits when the CLI goes away (stdin closes)", async () => {
    const w = await createAgentWorld(h);
    const workspace = w.workspaceOf("meera");
    mkdirSync(join(workspace, ".git"), { recursive: true });
    const tokenFile = writeTokenFile(workspace, w.tokens.meera);
    const child = spawn(process.execPath, [mcpProxyBin(), w.daemon.url, tokenFile]);
    const exited = new Promise<number | null>((done) => child.on("exit", done));
    child.stdin.end();
    expect(await exited).toBe(0);
  });
});
