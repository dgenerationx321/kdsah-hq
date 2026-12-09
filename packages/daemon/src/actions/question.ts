import { HqError, type ActionRow, type HqEvent } from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRuntime } from "../projects/runtime.js";

/**
 * The user's answer to an `ask_user` question (§1.8): one append records the answer on the Inbox
 * item, sends it to the agent as a message in the question's thread, and — when this was the agent's
 * last open question — lets it leave `needs_input` (§2.1). The caller then wakes the agent (§1.6).
 */
export const answerQuestion = (
  runtime: ProjectRuntime,
  action: ActionRow,
  text: string,
): { agentId: string } => {
  const agentId = action.agentId;
  const threadId = action.ref?.startsWith("thread:") === true ? action.ref.slice(7) : undefined;
  if (agentId === undefined || threadId === undefined) {
    throw new HqError("INTERNAL", `Question ${action.id} is missing its agent or thread`);
  }
  const agent = runtime.engine.state("agents")[agentId];
  const otherOpen = Object.values(runtime.engine.state("actions")).some(
    (a) =>
      a.id !== action.id && a.kind === "question" && a.agentId === agentId && a.status === "open",
  );
  const events: HqEvent[] = [
    {
      type: "action.resolved",
      actionId: action.id,
      resolution: "answered",
      by: "user",
      payload: { text },
    },
    {
      type: "message.sent",
      messageId: newOpaqueId("msg"),
      threadId,
      fromId: "user",
      toId: agentId,
      kind: "decision",
      body: text,
    },
  ];
  // Waiting on the user directly, or on a question the lead passed on (ADR 0087).
  if (
    agent?.status === "needs_input" &&
    (agent.reason === "ask_user" || agent.reason === "ask_lead") &&
    !otherOpen
  ) {
    events.push({ type: "agent.state", agentId, status: "idle" });
  }
  runtime.store.appendMany(events, { actor: "user" });
  return { agentId };
};
