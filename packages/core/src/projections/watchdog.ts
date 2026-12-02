import type { Projection, StoredEvent, WatchdogState } from "@kdsah-hq/shared";

export type { WatchdogRow, WatchdogState } from "@kdsah-hq/shared";

/**
 * The watchdog's memory (ADR 0031): any event an agent records itself is activity and clears its strike;
 * `watchdog.stuck` sets the strike. Events HQ records about an agent (a restart, a nudge) are not
 * activity, so they never reset the count.
 */
export const watchdogProjection: Projection<WatchdogState> = {
  name: "watchdog",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type === "agent.hired") {
      return { ...state, [e.agentId]: { agentId: e.agentId, lastActivityAt: e.at, strike: 0 } };
    }
    if (e.type === "watchdog.stuck") {
      const row = state[e.agentId];
      if (row === undefined) return state;
      return { ...state, [e.agentId]: { ...row, strike: e.strike, strikeAt: e.at } };
    }
    if (e.actor === "user" || e.actor === "hq") return state;
    const row = state[e.actor];
    if (row === undefined) return state;
    return { ...state, [e.actor]: { agentId: row.agentId, lastActivityAt: e.at, strike: 0 } };
  },
};
