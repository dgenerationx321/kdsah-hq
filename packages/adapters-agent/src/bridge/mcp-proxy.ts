#!/usr/bin/env node
import { readFileSync, writeSync } from "node:fs";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

/**
 * The Team MCP proxy (ADR 0016): `node mcp-proxy.js <hqUrl> <token file>`. A CLI that starts MCP servers
 * as processes (Codex) talks MCP to this process over stdio; it relays every message to HQ's Team MCP
 * over Streamable HTTP with the agent's own token, read from the owner-only token file — so the token
 * is never in an environment variable or on a command line. Identity still comes from the token (§1.6).
 *
 * - A failed request is answered with a JSON-RPC error instead of ending the process (the CLI does not
 *   restart a dead MCP server); a lost HQ session (daemon restart) is re-established by replaying the
 *   client's `initialize` and `notifications/initialized`.
 * - When the CLI goes away (stdin ends), the session is ended and the process exits: no orphans.
 * - stdout carries MCP messages only; diagnostics go to stderr.
 */

const log = (message: string): void => {
  writeSync(2, `KDSah-HQ MCP proxy: ${message}\n`);
};

const readToken = (path: string): string | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value !== "object" || value === null) return undefined;
    const fields = value as Record<string, unknown>;
    return fields.version === 1 && typeof fields.token === "string" && fields.token.length >= 20
      ? fields.token
      : undefined;
  } catch {
    return undefined;
  }
};

const [hqUrl = "", tokenFile = ""] = process.argv.slice(2);
const token = readToken(tokenFile);
if (!/^https?:\/\//u.test(hqUrl) || token === undefined) {
  log("HQ's address or the agent's token file is missing or damaged; restart the agent");
  process.exit(1);
}
const endpoint = new URL(`${hqUrl.replace(/\/+$/u, "")}/mcp`);

const local = new StdioServerTransport();
let initialize: JSONRPCMessage | undefined;
let initialized: JSONRPCMessage | undefined;
/** Request ids of replayed `initialize` calls, whose answers the CLI must not see twice. */
const replayIds = new Set<string | number>();

const isRequest = (
  m: JSONRPCMessage,
): m is JSONRPCMessage & { id: string | number; method: string } => "method" in m && "id" in m;

const forwardToCli = (message: JSONRPCMessage): void => {
  local.send(message).catch((error: unknown) => {
    log(`could not write to the CLI: ${error instanceof Error ? error.message : String(error)}`);
  });
};

const connect = async (): Promise<StreamableHTTPClientTransport> => {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  transport.onmessage = (message) => {
    if (
      "id" in message &&
      !("method" in message) &&
      message.id !== undefined &&
      replayIds.delete(message.id)
    ) {
      return; // the answer to a replayed initialize
    }
    // Later requests carry the negotiated protocol version, as a direct client's would.
    if (
      "result" in message &&
      initialize !== undefined &&
      "id" in initialize &&
      message.id === initialize.id
    ) {
      const version = (message.result as { protocolVersion?: unknown }).protocolVersion;
      if (typeof version === "string") transport.setProtocolVersion(version);
    }
    forwardToCli(message);
  };
  transport.onerror = (error) => {
    log(error.message);
  };
  await transport.start();
  return transport;
};

let upstream = await connect();

/** A lost session (daemon restarted): a new transport, then the client's handshake again. */
const reconnect = async (): Promise<void> => {
  await upstream.close().catch(() => undefined);
  upstream = await connect();
  if (initialize !== undefined && isRequest(initialize)) {
    replayIds.add(initialize.id);
    await upstream.send(initialize);
  }
  if (initialized !== undefined) await upstream.send(initialized);
};

const sessionLost = (error: unknown): boolean =>
  error instanceof Error && /\b(?:404|session)\b/iu.test(error.message);

const relay = async (message: JSONRPCMessage): Promise<void> => {
  if (isRequest(message) && message.method === "initialize") initialize = message;
  if ("method" in message && message.method === "notifications/initialized") initialized = message;
  try {
    await upstream.send(message);
  } catch (firstError) {
    let failure: unknown = firstError;
    if (sessionLost(firstError) && message !== initialize) {
      try {
        await reconnect();
        await upstream.send(message);
        return;
      } catch (retryError) {
        failure = retryError;
      }
    }
    const reason = failure instanceof Error ? failure.message : String(failure);
    log(`HQ refused or cannot be reached (${reason})`);
    if (isRequest(message)) {
      forwardToCli({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32603, message: `KDSah-HQ cannot be reached: ${reason}` },
      });
    }
  }
};

let queue: Promise<void> = Promise.resolve();
local.onmessage = (message) => {
  // In order: a request must never overtake the handshake before it.
  queue = queue.then(() => relay(message));
};

let ending = false;
const end = (): void => {
  if (ending) return;
  ending = true;
  void upstream
    .terminateSession()
    .catch(() => undefined)
    .then(() => upstream.close())
    .catch(() => undefined)
    .finally(() => process.exit(0));
};
local.onclose = end;
process.stdin.on("end", end);
process.stdin.on("close", end);

await local.start();
