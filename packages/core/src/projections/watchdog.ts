import type { Projection, StoredEvent, WatchdogState } from "@kdsah-hq/shared";

export type { WatchdogRow, WatchdogState } from "@kdsah-hq/shared";

/**
 * The watchdog's memory (ADR 0031): any event an agent records itself is activity; only progress clears its
 * strike — its own lifecycle (`agent.state` from SessionStart, UserPromptSubmit, Stop) moves the clock but
 * never the strike, so a restarted session that does nothing still reaches the third strike.
 * `watchdog.stuck` sets the strike. Events HQ records about an agent are not activity at all.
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
    if (e.type === "agent.state") {
      // Back from stuck (strike 3): watched from scratch again; otherwise only the clock moves.
      const strike = row.strike === 3 ? 0 : row.strike;
      return { ...state, [e.actor]: { ...row, lastActivityAt: e.at, strike } };
    }
    return { ...state, [e.actor]: { agentId: row.agentId, lastActivityAt: e.at, strike: 0 } };
  },
};
