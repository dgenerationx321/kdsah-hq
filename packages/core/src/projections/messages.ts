import type { MessagesState, Projection, StoredEvent } from "@kdsah-hq/shared";
import { illegal } from "./machines.js";

export type { MessageRow, MessagesState } from "@kdsah-hq/shared";

/** Endpoints that are not an agent: a message to them is never delivered to an agent session. */
const NOT_AN_AGENT = new Set(["user", "hq"]);

/**
 * The message queue (§1.6 waking an idle agent): `message.sent` queues a message, `message.delivered`
 * delivers it exactly once to the agent it was for (through `check_inbox` or the Stop hook). A delivered
 * message is settled: its final row goes to the §1.5 `messages` table, which keeps the history, and it
 * leaves memory, so this state only ever holds undelivered messages (ADR 0008).
 */
export const messagesProjection: Projection<MessagesState> = {
  name: "messages",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "message.sent": {
        if (state[e.messageId] !== undefined)
          throw illegal(`Message ${e.messageId} already exists`);
        return {
          ...state,
          [e.messageId]: {
            id: e.messageId,
            threadId: e.threadId,
            fromId: e.fromId,
            toId: e.toId,
            kind: e.kind,
            body: e.body,
            at: e.at,
            seq: e.id,
          },
        };
      }
      case "message.delivered": {
        const row = state[e.messageId];
        if (row === undefined)
          throw illegal(`Message ${e.messageId} does not exist or was already delivered`);
        if (row.deliveredAt !== undefined)
          throw illegal(`Message ${e.messageId} was already delivered`);
        if (NOT_AN_AGENT.has(row.toId))
          throw illegal(`Message ${e.messageId} is for ${row.toId}, not for an agent`);
        // "lead" is a role: whichever agent holds it receives the message.
        if (row.toId !== "lead" && row.toId !== e.agentId)
          throw illegal(`Message ${e.messageId} is for ${row.toId}, not ${e.agentId}`);
        return {
          ...state,
          [e.messageId]: { ...row, deliveredAt: e.at, deliveredTo: e.agentId, deliveredVia: e.via },
        };
      }
      default:
        return state;
    }
  },
};
