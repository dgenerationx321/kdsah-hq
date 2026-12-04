import type {
  AccessRequestRow,
  AllowlistView,
  GrantRow,
  NetworkBlockedRow,
} from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";

/** Settings → Network's pure reads (§1.7 Visibility, ADR 0057). */

// An IPv4 or IPv6 address: only websites (domains) can be asked for (ADR 0007).
const ADDRESS = /^(\d{1,3}(\.\d{1,3}){3}|\[?[0-9a-f:]+\]?)$/iu;

/** Whether `host` is covered by an allowlist (a domain covers its subdomains), or the list is open. */
export const allows = (list: AllowlistView | undefined, host: string): boolean => {
  if (list === undefined) return false;
  if (list.open) return true;
  const h = host.toLowerCase();
  return list.entries.some((e) => h === e.domain || h.endsWith(`.${e.domain}`));
};

/** What the user can do about one blocked request. */
export type BlockedState =
  | { kind: "address" }
  | { kind: "allowed" }
  | { kind: "gone" }
  | { kind: "waiting"; actionId: string }
  | { kind: "ask" };

export const blockedState = (
  row: NetworkBlockedRow,
  state: ProjectState,
  allowlists: Readonly<Record<string, AllowlistView>>,
): BlockedState => {
  if (ADDRESS.test(row.host)) return { kind: "address" };
  const agent = state.agents[row.agentId];
  if (agent === undefined || agent.status === "stopped") return { kind: "gone" };
  if (allows(allowlists[row.agentId], row.host)) return { kind: "allowed" };
  const waiting = Object.values(state.accessRequests).find(
    (r) =>
      r.agentId === row.agentId &&
      r.kind === "domain" &&
      r.value === row.host.toLowerCase() &&
      r.status === "pending",
  );
  return waiting === undefined ? { kind: "ask" } : { kind: "waiting", actionId: waiting.actionId };
};

/** The blocked-requests log, newest first. */
export const blockedLog = (state: ProjectState): NetworkBlockedRow[] =>
  Object.values(state.networkBlocked).sort((a, b) => b.id - a.id);

/** Every `request_access` (and request made on an agent's behalf), newest first. */
export const requestHistory = (state: ProjectState): AccessRequestRow[] =>
  Object.values(state.accessRequests).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));

/** Grants in force now (an ended one-hour grant counts as gone before the sweeper revokes it). */
export const activeGrants = (state: ProjectState, now: Date): GrantRow[] =>
  Object.values(state.grants)
    .filter(
      (g) =>
        g.status === "active" &&
        (g.expiresAt === undefined || Date.parse(g.expiresAt) > now.getTime()),
    )
    .sort((a, b) => b.grantedAt.localeCompare(a.grantedAt));
