import {
  DomainSchema,
  type AccessRequestRow,
  type AllowlistView,
  type GrantRow,
  type NetworkBlockedRow,
} from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";

/** Settings → Network's pure reads (§1.7 Visibility, ADR 0057). */

/** A host as the proxy compares it: lower case, without the root's trailing dot. */
export const normalHost = (host: string): string => host.toLowerCase().replace(/\.$/u, "");

/** Whether `host` is covered by an allowlist (a domain covers its subdomains), or the list is open. */
export const allows = (list: AllowlistView | undefined, host: string): boolean => {
  if (list === undefined) return false;
  if (list.open) return true;
  const h = normalHost(host);
  return list.entries.some((e) => h === e.domain || h.endsWith(`.${e.domain}`));
};

/** What the user can do about one blocked host. */
export type BlockedState =
  | { kind: "reading" }
  | { kind: "notDomain" }
  | { kind: "allowed" }
  | { kind: "gone" }
  | { kind: "waiting"; actionId: string }
  | { kind: "ask" };

/**
 * `allowlists` undefined: still being read (nothing is offered until they are, so an allowed host is
 * never asked for). Only website names can be asked for (ADR 0007): not addresses, single labels like
 * `localhost`, or anything else the daemon's domain rule refuses.
 */
export const blockedState = (
  row: Pick<NetworkBlockedRow, "agentId" | "host">,
  state: ProjectState,
  allowlists: Readonly<Record<string, AllowlistView>> | undefined,
): BlockedState => {
  const host = normalHost(row.host);
  if (!DomainSchema.safeParse(host).success) return { kind: "notDomain" };
  const agent = state.agents[row.agentId];
  if (agent === undefined || agent.status === "stopped") return { kind: "gone" };
  if (allowlists === undefined) return { kind: "reading" };
  if (allows(allowlists[row.agentId], host)) return { kind: "allowed" };
  const waiting = Object.values(state.accessRequests).find(
    (r) =>
      r.agentId === row.agentId &&
      r.kind === "domain" &&
      r.value === host &&
      r.status === "pending",
  );
  return waiting === undefined ? { kind: "ask" } : { kind: "waiting", actionId: waiting.actionId };
};

/** One agent's blocked requests to one host: the newest, and how many times it was refused. */
export interface BlockedGroup {
  agentId: NetworkBlockedRow["agentId"];
  host: string;
  latest: NetworkBlockedRow;
  count: number;
}

/** The blocked-requests log grouped by agent and host (repeats are one row), newest first. */
export const blockedLog = (state: ProjectState): BlockedGroup[] => {
  const groups = new Map<string, BlockedGroup>();
  for (const row of Object.values(state.networkBlocked)) {
    const host = normalHost(row.host);
    const key = `${row.agentId} ${host}`;
    const g = groups.get(key);
    if (g === undefined) groups.set(key, { agentId: row.agentId, host, latest: row, count: 1 });
    else
      groups.set(key, { ...g, latest: row.id > g.latest.id ? row : g.latest, count: g.count + 1 });
  }
  return [...groups.values()].sort((a, b) => b.latest.id - a.latest.id);
};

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

/** The team whose lists are shown, as a key that changes only when the lists can. */
export const teamKey = (state: ProjectState): string =>
  Object.values(state.agents)
    .filter((a) => a.status !== "stopped")
    .map((a) => `${a.id}:${a.role}`)
    .sort()
    .join(" ");
