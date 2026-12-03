import type { AgentRow, AgentView, StoredEvent } from "@kdsah-hq/shared";

/** The token hash stays inside the daemon (§1.13); clients get everything else. */
export const toAgentView = (row: AgentRow): AgentView => {
  const view: Partial<AgentRow> = { ...row };
  delete view.tokenHash;
  return view as AgentView;
};

/**
 * An event as clients see it (ADR 0045): the agent token hashes in `agent.hired` and `agent.state` stay
 * inside the daemon, like the snapshot's agent rows.
 */
export const redactEvent = (event: StoredEvent): StoredEvent => {
  if (event.type !== "agent.hired" && event.type !== "agent.state") return event;
  if (event.tokenHash === undefined) return event;
  const copy: Partial<typeof event> = { ...event };
  delete copy.tokenHash;
  return copy as StoredEvent;
};
