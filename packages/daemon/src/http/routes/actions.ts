import type { FastifyInstance } from "fastify";
import { HqError, hqErrorFromZod, ResolveActionBodySchema, type ActionRow } from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/**
 * `POST /api/projects/:id/actions/:actionId` (§2.3): resolve an Inbox item. Phase 0 handles the merge
 * approval point (§1.9): approve merges the PR through the provider and records the result; deny sends
 * the task back to its author (ADR 0003).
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
      if (!parsed.success)
        throw hqErrorFromZod("VALIDATION_FAILED", "The decision is not valid", parsed.error);
      const project = registry.get(request.params.id);
      const runtime = registry.runtime(project.id);
      const action: ActionRow | undefined =
        runtime.engine.state("actions")[request.params.actionId];
      if (action === undefined)
        throw new HqError("NOT_FOUND", `No Inbox item ${request.params.actionId}`);
      if (action.status !== "open")
        throw new HqError("CONFLICT", `Inbox item ${action.id} is already resolved`);
      if (action.kind !== "merge" || action.taskId === undefined || action.prNumber === undefined) {
        throw new HqError("CONFLICT", `Inbox items of kind ${action.kind} are not handled yet`);
      }
      const task = runtime.engine.state("tasks")[action.taskId];
      if (task?.status !== "ready_to_merge") {
        throw new HqError("CONFLICT", `Task ${action.taskId} is not ready to merge any more`, {
          fix: "It changed after this item was created; a new merge item appears once it is ready again.",
        });
      }

      if (parsed.data.decision === "approve") {
        if (supervisor === undefined)
          throw new HqError("CONFLICT", "No git provider is connected for this project");
        // The provider refuses a head that moved since the checks (new push) or a conflicting merge.
        await supervisor.provider(project.id).merge(action.prNumber);
        await supervisor.reconcile(project.id);
        runtime.store.append(
          {
            type: "action.resolved",
            actionId: action.id,
            resolution: "approved",
            by: "user",
          },
          { actor: "user" },
        );
      } else if (parsed.data.decision === "deny") {
        runtime.store.appendMany(
          [
            {
              type: "task.status",
              taskId: action.taskId,
              from: "ready_to_merge",
              to: "in_progress",
              reason: "merge denied",
            },
            {
              type: "action.resolved",
              actionId: action.id,
              resolution: "denied",
              by: "user",
            },
          ],
          { actor: "user" },
        );
      } else {
        throw new HqError("VALIDATION_FAILED", "A merge item can only be approved or denied");
      }
      return reply.send(runtime.engine.state("actions")[action.id]);
    },
  );
};
