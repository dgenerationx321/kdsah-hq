import type { AgentId, HqEventOf, MessageRow, MessagesState } from "@kdsah-hq/shared";

/**
 * An agent's undelivered messages (§1.8 `check_inbox`): those sent to it, plus those sent to `lead`
 * when it holds the lead role. Threads with the newest message come first; inside a thread, oldest
 * first so the conversation reads in order. Order is the order of sending (event ids), never clock
 * time alone. At most `limit` messages.
 */
export const inboxFor = (
  messages: MessagesState,
  agentId: AgentId,
  isLead: boolean,
  limit: number,
): MessageRow[] => {
  const mine = Object.values(messages).filter(
    (m) => m.deliveredAt === undefined && (m.toId === agentId || (isLead && m.toId === "lead")),
  );
  const threads = new Map<string, MessageRow[]>();
  for (const m of mine) threads.set(m.threadId, [...(threads.get(m.threadId) ?? []), m]);
  const ordered = [...threads.values()]
    .map((list) => list.sort((a, b) => a.seq - b.seq))
    .sort((a, b) => (b.at(-1)?.seq ?? 0) - (a.at(-1)?.seq ?? 0));
  return ordered.flat().slice(0, limit);
};

/** The `message.delivered` events for handing `rows` to `agentId`. */
export const deliveryEvents = (
  rows: readonly MessageRow[],
  agentId: AgentId,
  via: "check_inbox" | "stop_hook",
): HqEventOf<"message.delivered">[] =>
  rows.map((m) => ({ type: "message.delivered", messageId: m.id, agentId, via }));

/**
 * Messages as the agent reads them when they arrive through its Stop hook (§1.6): one block per
 * message with its kind, sender and thread, so the agent can reply with `send_message`.
 */
export const formatForAgent = (rows: readonly MessageRow[]): string =>
  [
    `You have ${String(rows.length)} new message${rows.length === 1 ? "" : "s"}. Reply with send_message (same threadId) when needed.`,
    ...rows.map((m) => `[${m.kind}] from ${m.fromId} (thread ${m.threadId}):\n${m.body}`),
  ].join("\n\n");
