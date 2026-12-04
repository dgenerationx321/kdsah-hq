import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HqError, hqErrorFromZod, type PrDiff } from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { ProjectRegistry } from "../../projects/registry.js";

const PrNumberSchema = z.coerce.number().int().positive().max(2_147_483_647);

/**
 * `GET /api/projects/:id/prs/:number/diff` (ADR 0045 §8, ADR 0051): the PR's diff at exactly the head a
 * merge approval binds to, so the Inbox shows what the passkey confirms. Read-only; the provider call
 * counts as the user's own (ADR 0020).
 */
export const registerPrRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
): void => {
  app.get<{ Params: { id: string; number: string } }>(
    "/api/projects/:id/prs/:number/diff",
    async (request): Promise<PrDiff & { prNumber: number }> => {
      const { id } = registry.get(request.params.id);
      const parsed = PrNumberSchema.safeParse(request.params.number);
      if (!parsed.success) {
        throw hqErrorFromZod("VALIDATION_FAILED", "The PR number is not valid", parsed.error);
      }
      if (supervisor?.isWired(id) !== true) {
        throw new HqError("CONFLICT", "No agents or git provider are connected for this project", {
          fix: "Start the project's agents (npx kdsah-hq start) so HQ can read its pull requests.",
        });
      }
      return { prNumber: parsed.data, ...(await supervisor.prDiff(id, parsed.data)) };
    },
  );
};
