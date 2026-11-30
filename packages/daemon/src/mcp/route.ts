import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { HqError } from "@kdsah-hq/shared";
import { identifyAgent } from "../agents/identify.js";
import { bearerToken } from "../http/auth.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { buildTeamMcpServer } from "./tools.js";

/**
 * `POST /mcp` (§2.3): the Team MCP server over Streamable HTTP, stateless. Each request is
 * authenticated by the agent's own token and served by a fresh server bound to that agent, so there
 * is no session another agent could reuse.
 */
export const registerMcpRoutes = (app: FastifyInstance, registry: ProjectRegistry): void => {
  app.post("/mcp", { config: { auth: "agent" } }, async (request, reply) => {
    const caller = identifyAgent(registry, bearerToken(request));
    if (caller === undefined)
      throw new HqError("UNAUTHORIZED", "Missing, unknown or stopped agent token");

    const server = buildTeamMcpServer(caller);
    // No sessionIdGenerator: stateless mode.
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    reply.hijack();
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(request.raw, reply.raw, request.body);
  });

  const notAllowed = () => {
    throw new HqError("NOT_FOUND", "The Team MCP server is stateless; use POST /mcp");
  };
  app.get("/mcp", { config: { auth: "agent" } }, notAllowed);
  app.delete("/mcp", { config: { auth: "agent" } }, notAllowed);
};
