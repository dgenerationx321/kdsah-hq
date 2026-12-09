import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { deliveryEvents, inboxFor } from "@kdsah-hq/core";
import {
  askUser,
  checkInbox,
  escalateQuestion,
  HqError,
  sendMessage,
  type AgentId,
  type AgentRow,
  type AskUserInput,
  type CheckInboxInput,
  type EscalateQuestionInput,
  type MessageRow,
  type SendMessageInput,
} from "@kdsah-hq/shared";
import { currentTask, HOOK_MOVABLE, type AgentCaller } from "../../agents/identify.js";
import { newOpaqueId } from "../../crypto.js";
import { threadParticipants } from "../../storage/sqlite/messages-queries.js";
import { passToUserEvents, questionInThread, replyEndsWait } from "../../actions/lead-questions.js";
import { ok, shorten, type Guard, type ToolContext } from "./common.js";

const messageView = (m: MessageRow) => ({
  messageId: m.id,
  threadId: m.threadId,
  from: m.fromId,
  kind: m.kind,
  body: m.body,
  at: m.at,
});

const activeAgents = (caller: AgentCaller): AgentRow[] =>
  Object.values(caller.runtime.engine.state("agents")).filter((a) => a.status !== "stopped");

interface Recipient {
  /** What the message is addressed to: the user, the lead role, or a teammate's id. */
  toId: "user" | "lead" | AgentId;
  /** The agent to wake when the message is queued, if any. */
  wake?: AgentId;
}

/**
 * Who a message is for: the user, the lead role (whichever agent holds it), or a teammate. Refused
 * in plain words otherwise (§2.4).
 */
const resolveRecipient = (caller: AgentCaller, to: string): Recipient => {
  const { agent } = caller;
  if (to === "user") return { toId: "user" };
  if (to === "lead") {
    if (agent.role === "lead") throw new HqError("VALIDATION_FAILED", "You are the lead");
    const lead = activeAgents(caller).find((a) => a.role === "lead");
    if (lead === undefined) {
      throw new HqError("CONFLICT", "There is no lead on this team yet", {
        fix: "Send your message to the user instead (to: 'user').",
      });
    }
    return { toId: "lead", wake: lead.id };
  }
  if (to === agent.id) {
    throw new HqError("VALIDATION_FAILED", "You cannot send a message to yourself");
  }
  const target = activeAgents(caller).find((a) => a.id === to);
  if (target === undefined) {
    throw new HqError("NOT_FOUND", `There is no teammate called ${to} on this project`, {
      fix: "Use an agent id from your team, 'lead' or 'user'.",
    });
  }
  return { toId: target.id, wake: target.id };
};

/**
 * The lead that answers teammates' questions first (OQ-38, ADR 0087): an active lead that can be woken.
 * Without one (none hired, stopped, offline) a question goes straight to the user.
 */
const answeringLead = (caller: AgentCaller): AgentRow | undefined => {
  if (caller.agent.role === "lead") return undefined;
  // Only a lead that can answer now: paused, stuck or waiting on the user itself, it would hold them.
  return activeAgents(caller).find(
    (a) =>
      a.role === "lead" &&
      (a.status === "idle" ||
        a.status === "working" ||
        a.status === "provisioning" ||
        a.status === "signing_in"),
  );
};

/** `check_inbox`, `send_message`, `ask_user`, `escalate_question` (§1.8, §1.6, §1.12, ADR 0087). */
export const registerMessagingTools = (
  server: McpServer,
  ctx: ToolContext,
  guarded: Guard,
): void => {
  const { caller } = ctx;
  const { agent, runtime } = caller;
  const isLead = agent.role === "lead";

  server.registerTool(
    "check_inbox",
    {
      description:
        "Returns messages sent to you that you have not seen yet, newest thread first. Each message is marked delivered.",
      inputSchema: checkInbox.shape,
    },
    guarded("check_inbox", ({ limit }: CheckInboxInput) => {
      const rows = inboxFor(runtime.engine.state("messages"), agent.id, isLead, limit);
      if (rows.length > 0) {
        runtime.store.appendMany(deliveryEvents(rows, agent.id, "check_inbox"), {
          actor: agent.id,
        });
      }
      return ok({ messages: rows.map(messageView) });
    }),
  );

  server.registerTool(
    "send_message",
    {
      description:
        "Sends a typed message (question, handoff, blocker, decision, info) to a teammate's id, 'lead' or 'user'. Pass threadId to reply in a thread.",
      inputSchema: sendMessage.shape,
    },
    guarded("send_message", (args: SendMessageInput) => {
      const recipient = resolveRecipient(caller, args.to);
      let threadId = args.threadId;
      if (threadId === undefined) {
        threadId = newOpaqueId("thr");
      } else {
        const members = threadParticipants(runtime.db, threadId);
        if (members.size === 0) {
          throw new HqError("NOT_FOUND", `Thread ${threadId} does not exist`, {
            fix: "Leave threadId out to start a new thread.",
          });
        }
        if (!members.has(agent.id) && !(isLead && members.has("lead"))) {
          throw new HqError("FORBIDDEN", `You are not part of thread ${threadId}`);
        }
      }
      const messageId = newOpaqueId("msg");
      runtime.store.append(
        {
          type: "message.sent",
          messageId,
          threadId,
          fromId: agent.id,
          toId: recipient.toId,
          kind: args.kind,
          body: args.body,
        },
        { actor: agent.id },
      );
      // The lead's answer to a teammate's question ends its wait (ADR 0087).
      if (
        isLead &&
        args.threadId !== undefined &&
        recipient.toId !== "user" &&
        recipient.toId !== "lead" &&
        replyEndsWait(runtime, threadId, recipient.toId, args.kind)
      ) {
        runtime.store.append(
          { type: "agent.state", agentId: recipient.toId, status: "idle" },
          { actor: agent.id },
        );
      }
      if (recipient.wake !== undefined) ctx.wake(recipient.wake);
      return ok({ messageId, threadId });
    }),
  );

  server.registerTool(
    "ask_user",
    {
      description:
        "Asks the user a question; it becomes an item in their Inbox. The answer arrives as a message (check_inbox).",
      inputSchema: askUser.shape,
    },
    guarded("ask_user", (args: AskUserInput) => {
      const task = currentTask(caller);
      if (args.taskId !== undefined && args.taskId !== task?.id) {
        throw new HqError("FORBIDDEN", `Task ${args.taskId} is not the task you are working on`, {
          fix: "Leave taskId out, or call get_my_task to see your current task.",
        });
      }
      const threadId = newOpaqueId("thr");
      const actionId = newOpaqueId("act");
      const body =
        args.options.length === 0
          ? args.question
          : `${args.question}\n\nOptions:\n${args.options.map((o) => `- ${o}`).join("\n")}`;
      // A state HQ set (paused, stuck…) is never replaced by an agent's own question.
      const waiting = HOOK_MOVABLE.includes(agent.status)
        ? [
            {
              type: "agent.state" as const,
              agentId: agent.id,
              status: "needs_input" as const,
              reason: "ask_user" as const,
            },
          ]
        : [];
      // A teammate's question goes to the lead first (OQ-38, ADR 0087); it waits on the lead, not on
      // the user (shown as such, never as "waiting for you").
      const lead = answeringLead(caller);
      if (lead !== undefined) {
        const onLead = waiting.map((e) => ({ ...e, reason: "ask_lead" as const }));
        runtime.store.appendMany(
          [
            {
              type: "message.sent",
              messageId: newOpaqueId("msg"),
              threadId,
              fromId: agent.id,
              toId: "lead",
              kind: "question",
              body: task === undefined ? body : `[${task.id}] ${body}`,
            },
            ...onLead,
          ],
          { actor: agent.id },
        );
        ctx.wake(lead.id);
        return ok({
          threadId,
          message:
            "Your question went to your lead, who answers it or passes it to the user. The answer will arrive as a message in this thread (check_inbox).",
        });
      }
      runtime.store.appendMany(
        [
          {
            type: "message.sent",
            messageId: newOpaqueId("msg"),
            threadId,
            fromId: agent.id,
            toId: "user",
            kind: "question",
            body,
          },
          {
            type: "action.created",
            actionId,
            kind: "question",
            title: shorten(args.question, 200),
            body,
            agentId: agent.id,
            ...(task === undefined ? {} : { taskId: task.id }),
            ref: `thread:${threadId}`,
          },
          ...waiting,
        ],
        { actor: agent.id },
      );
      return ok({
        actionId,
        threadId,
        message: "Your question is in the user's Inbox. The answer will arrive as a message.",
      });
    }),
  );

  server.registerTool(
    "escalate_question",
    {
      description:
        "Lead only: passes a teammate's question (its threadId from check_inbox) to the user, with your note (what you checked, your suggested default). The user's answer goes back to the teammate.",
      inputSchema: escalateQuestion.shape,
    },
    guarded("escalate_question", ({ threadId, note }: EscalateQuestionInput) => {
      const asked = questionInThread(runtime, threadId, agent.id);
      if (asked === undefined) {
        throw new HqError("NOT_FOUND", `Thread ${threadId} has no teammate's question for you`, {
          fix: "Use the threadId of a question message from check_inbox.",
        });
      }
      const { events, actionId, askerId } = passToUserEvents(
        runtime,
        asked,
        agent.id,
        note.trim() === "" ? "" : `From the lead: ${note.trim()}`,
        (body) => shorten(body, 200),
      );
      runtime.store.appendMany(events, { actor: agent.id });
      ctx.wake(askerId);
      return ok({
        actionId,
        message: "The question is in the user's Inbox; the answer goes to the teammate.",
      });
    }),
  );
};
