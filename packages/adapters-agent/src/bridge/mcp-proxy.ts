#!/usr/bin/env node
import { readFileSync, writeSync } from "node:fs";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

/**
 * The Team MCP proxy (ADR 0016): `node mcp-proxy.js <hqUrl> <token file>`. A CLI that starts MCP servers
 * as processes (Codex) talks MCP to this process over stdio; it relays every message to HQ's Team MCP
 * over Streamable HTTP with the agent's own token, read from the owner-only token file — so the token
 * is never in an environment variable or on a command line. Identity still comes from the token (§1.6).
 */

const fail = (message: string): never => {
  writeSync(2, `KDSah-HQ MCP proxy: ${message}\n`);
  process.exit(1);
};

const readToken = (path: string): string => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value === "object" && value !== null && "token" in value) {
      const token = value.token;
      if (typeof token === "string" && token.length >= 20) return token;
    }
  } catch {
    // reported below
  }
  return fail("the agent's token file is missing or damaged; restart the agent");
};

const [hqUrl = "", tokenFile = ""] = process.argv.slice(2);
if (!/^https?:\/\//u.test(hqUrl)) fail("HQ's address is missing");
const token = readToken(tokenFile);

const upstream = new StreamableHTTPClientTransport(new URL(`${hqUrl.replace(/\/+$/u, "")}/mcp`), {
  requestInit: { headers: { authorization: `Bearer ${token}` } },
});
const local = new StdioServerTransport();

local.onmessage = (message) => {
  upstream.send(message).catch((error: unknown) => {
    fail(`HQ cannot be reached (${error instanceof Error ? error.message : String(error)})`);
  });
};
upstream.onmessage = (message) => {
  void local.send(message);
};
upstream.onerror = (error) => {
  writeSync(2, `KDSah-HQ MCP proxy: ${error.message}\n`);
};
local.onclose = () => {
  void upstream.close().finally(() => process.exit(0));
};

await upstream.start();
await local.start();
