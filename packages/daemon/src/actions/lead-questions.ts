import { HqError, type AgentId, type HqEvent } from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRuntime } from "../projects/runtime.js";
import { withSqliteErrors } from "../storage/sqlite/errors.js";

/**
 * Teammates' questions to the lead (OQ-38, ADR 0087): reading them, passing one to the user (the lead's
 * `escalate_question`, or HQ itself when the lead lets it wait too long), and whether the asker may stop
 * waiting. Questions are read from the messages table, which keeps delivered messages too (ADR 0008).
 */

/** How long a teammate's question may wait on the lead before HQ passes it to the user itself. */
export const LEAD_ANSWER_MS = 10 * 60_000;

export interface LeadQuestion {
  threadId: string;
  fromId: string;
  body: string;
  at: string;
}

/** A task id the question was asked about (`[M1-T01] …`, set when it was asked). */
const taskOf = (body: string): string | undefined => /^\[(M\d+-T\d+)\] /u.exec(body)?.[1];

/** The newest teammate's question to the lead in a thread (to `lead` or to the lead's own id). */
export const questionInThread = (
  runtime: ProjectRuntime,
  threadId: string,
  leadId: string | undefined,
): LeadQuestion | undefined =>
  withSqliteErrors(
    "reading a question to the lead",
    () =>
      runtime.db.sqlite
        .prepare(
          "SELECT thread_id AS threadId, from_id AS fromId, body, at FROM messages WHERE thread_id = ? AND kind = 'question' AND (to_id = 'lead' OR to_id = ?) ORDER BY at DESC, rowid DESC LIMIT 1",
        )
        .get(threadId, leadId ?? "lead") as LeadQuestion | undefined,
  );

/** An agent's newest question to the lead, in any thread. */
const newestQuestionOf = (runtime: ProjectRuntime, agentId: string): LeadQuestion | undefined =>
  withSqliteErrors(
    "reading a question to the lead",
    () =>
      runtime.db.sqlite
        .prepare(
          "SELECT thread_id AS threadId, from_id AS fromId, body, at FROM messages WHERE from_id = ? AND to_id = 'lead' AND kind = 'question' ORDER BY at DESC, rowid DESC LIMIT 1",
        )
        .get(agentId) as LeadQuestion | undefined,
  );

const passedOn = (runtime: ProjectRuntime, threadId: string): boolean =>
  Object.values(runtime.engine.state("actions")).some(
    (a) => a.kind === "question" && a.ref === `thread:${threadId}`,
  );

/**
 * Whether the lead's reply in `threadId` to `askerId` ends the asker's wait: the thread holds the
 * asker's newest question to the lead, it is not answered yet, it was not passed to the user, and the
 * reply is an answer (not an `info` "checking").
 */
export const replyEndsWait = (
  runtime: ProjectRuntime,
  threadId: string,
  askerId: string,
  kind: string,
): boolean => {
  if (kind === "info") return false;
  const asker = runtime.engine.state("agents")[askerId];
  if (asker?.status !== "needs_input" || asker.reason !== "ask_lead") return false;
  const newest = newestQuestionOf(runtime, askerId);
  return newest?.threadId === threadId && !passedOn(runtime, threadId);
};

/**
 * The events that pass a teammate's question to the user: the Inbox question for the asker (with the
 * task it was asked about), the question to the user, and a word to the asker in its thread.
 */
export const passToUserEvents = (
  runtime: ProjectRuntime,
  q: LeadQuestion,
  fromId: AgentId | "hq",
  note: string,
  title: (body: string) => string,
): { events: HqEvent[]; actionId: string; askerId: AgentId } => {
  const asker = runtime.engine.state("agents")[q.fromId];
  if (asker === undefined || asker.status === "stopped") {
    throw new HqError("CONFLICT", `The teammate who asked (${q.fromId}) is no longer on the team`);
  }
  if (passedOn(runtime, q.threadId)) {
    throw new HqError("CONFLICT", "This question is already in the user's Inbox");
  }
  const body = (note.trim() === "" ? q.body : `${q.body}\n\n${note.trim()}`).slice(0, 4000);
  const actionId = newOpaqueId("act");
  const taskId = taskOf(q.body);
  const task = taskId === undefined ? undefined : runtime.engine.state("tasks")[taskId];
  return {
    actionId,
    askerId: asker.id,
    events: [
      {
        type: "message.sent",
        messageId: newOpaqueId("msg"),
        threadId: q.threadId,
        fromId,
        toId: "user",
        kind: "question",
        body,
      },
      {
        type: "action.created",
        actionId,
        kind: "question",
        title: title(q.body),
        body,
        agentId: asker.id,
        ...(task === undefined ? {} : { taskId: task.id }),
        ref: `thread:${q.threadId}`,
      },
      {
        type: "message.sent",
        messageId: newOpaqueId("msg"),
        threadId: q.threadId,
        fromId,
        toId: asker.id,
        kind: "info",
        body: "Your question was passed to the user; their answer will come to you in this thread.",
      },
      // Now waiting on the user, and shown so (Needs you), until the user answers.
      ...(asker.status === "needs_input" && asker.reason === "ask_lead"
        ? [
            {
              type: "agent.state" as const,
              agentId: asker.id,
              status: "needs_input" as const,
              reason: "ask_user" as const,
            },
          ]
        : []),
    ],
  };
};

/**
 * Questions the lead let wait longer than `LEAD_ANSWER_MS` (read and forgotten, or a lead that never
 * got to them): HQ passes each to the user itself, saying so. Returns the askers to wake.
 */
export const passStaleQuestions = (
  runtime: ProjectRuntime,
  now: Date,
  title: (body: string) => string,
  onError: (error: unknown, agentId: string) => void = () => undefined,
): AgentId[] => {
  const before = new Date(now.getTime() - LEAD_ANSWER_MS).toISOString();
  const waiting = Object.values(runtime.engine.state("agents")).filter(
    (a) => a.status === "needs_input" && a.reason === "ask_lead",
  );
  const woken: AgentId[] = [];
  for (const agent of waiting) {
    const q = newestQuestionOf(runtime, agent.id);
    if (q === undefined || q.at > before) continue;
    // The lead's answer already ended the wait (replyEndsWait), so a waiting asker is unanswered.
    if (passedOn(runtime, q.threadId)) continue;
    // One asker's trouble never stops the others.
    try {
      const { events, askerId } = passToUserEvents(
        runtime,
        q,
        "hq",
        `The lead did not answer within ${String(LEAD_ANSWER_MS / 60_000)} minutes, so HQ passed this on.`,
        title,
      );
      runtime.store.appendMany(events, { actor: "hq" });
      woken.push(askerId);
    } catch (error) {
      onError(error, agent.id);
    }
  }
  return woken;
};
