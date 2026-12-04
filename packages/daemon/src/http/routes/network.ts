import type { FastifyInstance } from "fastify";
import {
  HqError,
  hqErrorFromZod,
  RequestOnBehalfBodySchema,
  type NetworkView,
} from "@kdsah-hq/shared";
import { recordAccessRequest, workingTask } from "../../access/request.js";
import type { NetworkService } from "../../network/network.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/**
 * Settings → Network (§1.7 Visibility, ADR 0057): each agent's effective allowlist with its layers, read
 * fresh (grants, expiry and settings change it), and "request on the agent's behalf" for a blocked
 * host: an access request in the Inbox like the agent's own, decided there with the passkey.
 */
export const registerNetworkRoutes = (
  app: FastifyInstance,
  deps: { registry: ProjectRegistry; network: NetworkService | undefined },
): void => {
  const { registry, network } = deps;

  app.get<{ Params: { id: string } }>("/api/projects/:id/network", (request): NetworkView => {
    const project = registry.get(request.params.id);
    return {
      allowlists: network?.allowlistsOf(project.id) ?? {},
      configError: network?.configError(project.id) ?? null,
    };
  });

  app.post<{ Params: { id: string } }>("/api/projects/:id/access-requests", (request) => {
    const project = registry.get(request.params.id);
    const parsed = RequestOnBehalfBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The request is not valid", parsed.error);
    }
    const { agentId } = parsed.data;
    // As the proxy compares hosts: lower case, no trailing dot.
    const value = parsed.data.value.toLowerCase().replace(/\.$/u, "");
    const runtime = registry.runtime(project.id);
    const agents = runtime.engine.state("agents");
    const agent = Object.hasOwn(agents, agentId) ? agents[agentId] : undefined;
    if (agent === undefined || agent.status === "stopped") {
      throw new HqError("NOT_FOUND", `No working agent ${agentId} in this project`);
    }
    const task = workingTask(runtime, agent.id);
    return recordAccessRequest(runtime, {
      agentId: agent.id,
      agentName: agent.name,
      ...(task === undefined ? {} : { taskId: task.id }),
      kind: "domain",
      value,
      reason: `You asked for this on ${agent.name}'s behalf from the blocked-requests log in Settings.`,
      actor: "user",
    });
  });
};
