import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { HqHome } from "../home.js";
import type { FastifyInstance } from "fastify";
import { HqError, type GitProvider } from "@kdsah-hq/shared";
import { identifyAgent } from "../agents/identify.js";
import { bearerToken } from "../http/auth.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { buildTeamMcpServer } from "./tools/index.js";

/**
 * `POST /mcp` (§2.3): the Team MCP server over Streamable HTTP, stateless. Each request is
 * authenticated by the agent's own token and served by a fresh server bound to that agent, so there
 * is no session another agent could reuse.
 */
export const registerMcpRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  /** Wakes an idle agent with new messages (the supervisor's `wake`); absent when no agents run here. */
  wake?: (projectId: string, agentId: string) => void,
  /** The machine's agent limit, for team proposals (§1.9). */
  machineMax?: () => number,
  /** HQ's home, for tools that store files there (the spec, ADR 0039). */
  home?: HqHome,
  /** The project's git provider and PR polling, for `open_pr` (ADR 0066); absent: no agents run here. */
  prs?: {
    provider: (projectId: string) => GitProvider | undefined;
    reconcile: (projectId: string) => void;
  },
): void => {
  app.post("/mcp", { config: { auth: "agent" } }, async (request, reply) => {
    const caller = identifyAgent(registry, bearerToken(request));
    if (caller === undefined)
      throw new HqError("UNAUTHORIZED", "Missing, unknown or stopped agent token");

    const server = buildTeamMcpServer({
      caller,
      wake: (agentId) => wake?.(caller.projectId, agentId),
      config: () => registry.config(caller.projectId),
      ...(machineMax === undefined ? {} : { machineMax }),
      ...(home === undefined ? {} : { home }),
      ...(prs === undefined
        ? {}
        : {
            provider: () => prs.provider(caller.projectId),
            reconcile: () => {
              prs.reconcile(caller.projectId);
            },
          }),
    });
    // No sessionIdGenerator: stateless mode.
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    // Until hijack, Fastify can still answer an error; after it, we must answer ourselves.
    await server.connect(transport);
    reply.hijack();
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      request.log.error({ err: error }, "Team MCP request failed");
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "content-type": "application/json" });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32603, message: "Internal error" },
          }),
        );
      } else {
        reply.raw.destroy();
      }
    }
  });

  // Stateless server: no SSE stream to open and no session to delete (Streamable HTTP expects 405).
  const notAllowed = (
    _request: unknown,
    reply: { header(name: string, value: string): unknown },
  ) => {
    reply.header("allow", "POST");
    throw new HqError("METHOD_NOT_ALLOWED", "The Team MCP server is stateless; use POST /mcp");
  };
  app.get("/mcp", { config: { auth: "agent" } }, notAllowed);
  app.delete("/mcp", { config: { auth: "agent" } }, notAllowed);
};
