import type { NetworkBlockedState, Projection, StoredEvent } from "@kdsah-hq/shared";

export type { NetworkBlockedRow, NetworkBlockedState } from "@kdsah-hq/shared";

/** How many blocked requests the log keeps (the newest); older ones stay in the event log. */
export const NETWORK_BLOCKED_KEEP = 200;

/**
 * The newest blocked requests (§1.7 Visibility: "a log of blocked requests … with one-click 'request on
 * the agent's behalf'", ADR 0057), keyed by event id. Each `network.blocked` is already at most one per
 * agent and host per minute (ADR 0018).
 */
export const networkBlockedProjection: Projection<NetworkBlockedState> = {
  name: "networkBlocked",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type !== "network.blocked") return state;
    const rows = [
      ...Object.values(state),
      {
        id: e.id,
        agentId: e.agentId,
        host: e.host,
        ...(e.port === undefined ? {} : { port: e.port }),
        via: e.via,
        at: e.at,
      },
    ]
      .sort((a, b) => a.id - b.id)
      .slice(-NETWORK_BLOCKED_KEEP);
    return Object.fromEntries(rows.map((r) => [String(r.id), r]));
  },
};
