import type { FastifyInstance } from "fastify";
import {
  AnswerPayloadSchema,
  HqError,
  hqErrorFromZod,
  ResolveActionBodySchema,
} from "@kdsah-hq/shared";
import { answerQuestion } from "../../actions/question.js";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { ApprovalService } from "../../approvals/approval-service.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/**
 * `POST /api/projects/:id/actions/:actionId` (§2.3): resolve an Inbox item, by its kind.
 * - merge (§1.9): approve merges the checked head through the provider; deny sends the task back to
 *   its author (ADR 0003). Runs in the project's work queue.
 * - question (`ask_user`, §1.8): answer with `{ text }`; the agent gets it as a message and is woken.
 * Other kinds are resolved by the tasks that introduce them (access: P1-10; spec, team, milestone:
 * Phase 2).
 */
export const registerActionRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
  approvals: ApprovalService,
): void => {
  app.post<{ Params: { id: string; actionId: string } }>(
    "/api/projects/:id/actions/:actionId",
    async (request, reply) => {
      const parsed = ResolveActionBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw hqErrorFromZod("VALIDATION_FAILED", "The decision is not valid", parsed.error);
      }
      const project = registry.get(request.params.id);
      const runtime = registry.runtime(project.id);
      const action = runtime.engine.state("actions")[request.params.actionId];
      if (action === undefined) {
        throw new HqError("NOT_FOUND", `Inbox item ${request.params.actionId} does not exist`);
      }
      if (action.status !== "open") {
        throw new HqError("CONFLICT", `Inbox item ${action.id} is already resolved`);
      }
      const { decision, payload } = parsed.data;
      // Every approval point needs the user's passkey for exactly this decision (ADR 0011).
      await approvals.verify(parsed.data.approval as never, {
        kind: "action",
        projectId: project.id,
        actionId: action.id,
        decision,
      });

      switch (action.kind) {
        case "merge": {
          if (supervisor?.isWired(project.id) !== true) {
            throw new HqError(
              "CONFLICT",
              "No agents or git provider are connected for this project",
            );
          }
          if (decision !== "approve" && decision !== "deny") {
            throw new HqError("VALIDATION_FAILED", "A merge item can only be approved or denied");
          }
          return reply.send(await supervisor.resolveMerge(project.id, action.id, decision));
        }
        case "question": {
          if (decision !== "answer") {
            throw new HqError("VALIDATION_FAILED", "A question can only be answered", {
              fix: 'Send { "decision": "answer", "payload": { "text": "…" } }.',
            });
          }
          const answer = AnswerPayloadSchema.safeParse(payload);
          if (!answer.success) {
            throw hqErrorFromZod("VALIDATION_FAILED", "The answer is not valid", answer.error);
          }
          const { agentId } = answerQuestion(runtime, action, answer.data.text);
          supervisor?.wake(project.id, agentId);
          return reply.send(runtime.engine.state("actions")[action.id]);
        }
        default:
          throw new HqError(
            "CONFLICT",
            `Inbox items of kind ${action.kind} cannot be resolved here yet`,
          );
      }
    },
  );
};
