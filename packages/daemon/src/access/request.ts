import {
  HqError,
  accessValueProblem,
  type AccessKind,
  type AgentId,
  type TaskId,
} from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRuntime } from "../projects/runtime.js";

const shorten = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** The task an agent is working on, if any (the one an access request is about). */
export const workingTask = (runtime: ProjectRuntime, agentId: string) =>
  Object.values(runtime.engine.state("tasks")).find(
    (task) =>
      task.assignee === agentId &&
      ["assigned", "in_progress", "checks", "gates", "ready_to_merge", "blocked"].includes(
        task.status,
      ),
  );

/**
 * Records an access request and its Inbox item (§1.7, ADR 0007): from the agent's own `request_access`,
 * or from the user on the agent's behalf (ADR 0057). Either way the user decides in the Inbox, with the
 * passkey. A second pending request for the same thing is refused.
 */
export const recordAccessRequest = (
  runtime: ProjectRuntime,
  input: {
    agentId: AgentId;
    agentName: string;
    taskId?: TaskId;
    kind: AccessKind;
    value: string;
    reason: string;
    actor: AgentId | "user";
  },
): { requestId: string; actionId: string } => {
  const problem = accessValueProblem(input.kind, input.value);
  if (problem !== undefined) throw new HqError("VALIDATION_FAILED", problem);
  if (input.reason.length > 2000) {
    throw new HqError("VALIDATION_FAILED", "The reason must be at most 2000 characters");
  }
  const pending = Object.values(runtime.engine.state("accessRequests")).find(
    (r) =>
      r.agentId === input.agentId &&
      r.kind === input.kind &&
      r.value === input.value &&
      r.status === "pending",
  );
  if (pending !== undefined) {
    throw new HqError("CONFLICT", `${input.kind} ${input.value} is already asked for`, {
      fix: "Decide the waiting request in the Inbox.",
    });
  }
  const requestId = newOpaqueId("req");
  const actionId = newOpaqueId("act");
  runtime.store.appendMany(
    [
      {
        type: "access.requested",
        requestId,
        actionId,
        agentId: input.agentId,
        ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
        kind: input.kind,
        value: input.value,
        reason: input.reason,
      },
      {
        type: "action.created",
        actionId,
        kind: "access",
        title: shorten(`${input.agentName} asks for ${input.kind} ${input.value}`, 200),
        body: input.reason,
        agentId: input.agentId,
        ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
        ref: `request:${requestId}`,
      },
    ],
    { actor: input.actor },
  );
  return { requestId, actionId };
};
