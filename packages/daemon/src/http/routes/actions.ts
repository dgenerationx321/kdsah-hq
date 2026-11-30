import type { FastifyInstance } from "fastify";
import { HqError, hqErrorFromZod, ResolveActionBodySchema } from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/**
 * `POST /api/projects/:id/actions/:actionId` (§2.3): resolve an Inbox item. Phase 0 handles the merge
 * approval point (§1.9): approve merges the checked head through the provider and records the result;
 * deny sends the task back to its author (ADR 0003). The decision runs in the project's work queue.
 */
export const registerActionRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
): void => {
  app.post<{ Params: { id: string; actionId: string } }>(
    "/api/projects/:id/actions/:actionId",
    async (request, reply) => {
      const parsed = ResolveActionBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw hqErrorFromZod("VALIDATION_FAILED", "The decision is not valid", parsed.error);
      }
      const project = registry.get(request.params.id);
      if (supervisor?.isWired(project.id) !== true) {
        throw new HqError("CONFLICT", "No agents or git provider are connected for this project");
      }
      const decision = parsed.data.decision;
      if (decision !== "approve" && decision !== "deny") {
        throw new HqError("VALIDATION_FAILED", "A merge item can only be approved or denied");
      }
      return reply.send(
        await supervisor.resolveMerge(project.id, request.params.actionId, decision),
      );
    },
  );
};
