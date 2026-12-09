import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HqError, hqErrorFromZod } from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import { newOpaqueId } from "../../crypto.js";
import type { ProjectRegistry } from "../../projects/registry.js";
import { withSqliteErrors } from "../../storage/sqlite/errors.js";

/**
 * The user's chat with the lead (OQ-39, ADR 0089): the owner asks how the work stands or tells the lead
 * what to do; the lead answers in the same thread with `send_message` to `user`. Plan and team changes
 * still go through their approvals: a chat message is never an approval. Read from the messages table,
 * which keeps delivered messages too (ADR 0008).
 */

/** How long "replying" may show for one message. */
const REPLYING_MS = 10 * 60_000;

const SendBody = z.strictObject({
  body: z.string().trim().min(1, { error: "must not be empty" }).max(4000),
});
const ListQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export interface LeadChatMessage {
  messageId: string;
  threadId: string;
  from: "user" | "lead";
  body: string;
  at: string;
  /** When the lead read the user's message (check_inbox): the second tick. */
  readAt?: string;
}

interface Row {
  messageId: string;
  threadId: string;
  fromId: string;
  body: string;
  at: string;
  readAt: string | null;
}

export const registerLeadChatRoutes = (
  app: FastifyInstance,
  deps: { registry: ProjectRegistry; supervisor: AgentSupervisor | undefined },
): void => {
  const { registry, supervisor } = deps;

  app.get<{ Params: { id: string } }>("/api/projects/:id/lead-chat", (request) => {
    const parsed = ListQuery.safeParse(request.query);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The request is not valid", parsed.error);
    }
    const project = registry.get(request.params.id);
    const runtime = registry.runtime(project.id);
    const agents = Object.values(runtime.engine.state("agents"));
    const leadIds = agents.filter((a) => a.role === "lead").map((a) => a.id);
    const marks = leadIds.map(() => ", ?").join("");
    // Only the chat: the user's chat messages (the only questions the user sends the lead), and the
    // lead's answers in those threads. Approvals, send-backs and passed-on questions stay out.
    const rows = withSqliteErrors(
      "reading the chat with the lead",
      () =>
        runtime.db.sqlite
          .prepare(
            `SELECT id AS messageId, thread_id AS threadId, from_id AS fromId, body, at,
                    delivered_at AS readAt
             FROM messages
             WHERE (from_id = 'user' AND to_id = 'lead' AND kind = 'question')
                OR (to_id = 'user' AND from_id IN ('lead'${marks}) AND thread_id IN (
                  SELECT thread_id FROM messages
                  WHERE from_id = 'user' AND to_id = 'lead' AND kind = 'question'))
             ORDER BY at DESC, rowid DESC LIMIT ?`,
          )
          .all(...leadIds, parsed.data.limit) as Row[],
    );
    const messages: LeadChatMessage[] = rows.reverse().map((r) => ({
      messageId: r.messageId,
      threadId: r.threadId,
      from: r.fromId === "user" ? "user" : "lead",
      body: r.body,
      at: r.at,
      ...(r.fromId === "user" && r.readAt !== null ? { readAt: r.readAt } : {}),
    }));
    // "Replying" only while the lead is at work on the user's newest, unanswered message, and not for
    // ever: a lead that read it and went idle without answering shows nothing.
    const lead = agents.find((a) => a.role === "lead" && a.status !== "stopped");
    const last = messages.at(-1);
    const fresh =
      last !== undefined &&
      runtime.clock.now().getTime() - new Date(last.at).getTime() < REPLYING_MS;
    const replying = last?.from === "user" && fresh && lead?.status === "working";
    return { messages, replying, ...(lead === undefined ? {} : { lead: lead.name }) };
  });

  app.post<{ Params: { id: string } }>("/api/projects/:id/lead-chat", (request) => {
    const parsed = SendBody.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The message is not valid", parsed.error);
    }
    const project = registry.get(request.params.id);
    const runtime = registry.runtime(project.id);
    const lead = Object.values(runtime.engine.state("agents")).find(
      (a) => a.role === "lead" && a.status !== "stopped",
    );
    if (lead === undefined) {
      throw new HqError("CONFLICT", "This project has no lead yet", {
        fix: "Send a PRD first: HQ hires the lead, and you can talk to it here.",
      });
    }
    const messageId = newOpaqueId("msg");
    const threadId = newOpaqueId("thr");
    runtime.store.append(
      {
        type: "message.sent",
        messageId,
        threadId,
        fromId: "user",
        toId: "lead",
        kind: "question",
        body: parsed.data.body,
      },
      { actor: "user" },
    );
    supervisor?.wake(project.id, lead.id);
    return { messageId, threadId };
  });
};
