import type { Projection, StackDomainsState, StoredEvent } from "@kdsah-hq/shared";

export type { StackDomainRow, StackDomainsState } from "@kdsah-hq/shared";

/**
 * Detected stack domains the user decided on (OQ-20, ADR 0065), keyed by domain: the newest decision
 * wins. A domain detected later (a new dependency) has no row until the user decides: it is never added
 * on its own.
 */
export const stackDomainsProjection: Projection<StackDomainsState> = {
  name: "stackDomains",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type !== "stack.domains.decided") return state;
    const next = { ...state };
    for (const d of e.decisions) {
      next[d.domain] = {
        stackId: d.stackId,
        status: d.decision === "allow" ? "allowed" : "denied",
        decidedAt: e.at,
      };
    }
    return next;
  },
};
