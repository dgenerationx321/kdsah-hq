import type { ClientEvent } from "@kdsah-hq/shared";
import type { MessageKey } from "../../i18n/en.js";

/** Pure reads for the Timeline (P3-08 part B): events in plain words, kinds, filters, the audit. */

/** An event as the Timeline reads it: its type, ids and fields (shapes vary by type). */
type AnyEvent = ClientEvent & Record<string, unknown>;

/** The groups the kind filter offers. */
export const KINDS = [
  "tasks",
  "prs",
  "team",
  "approvals",
  "access",
  "messages",
  "cost",
  "system",
] as const;
export type Kind = (typeof KINDS)[number];

/** Which group an event type belongs to (unknown types are "system"). */
export const kindOf = (type: string): Kind => {
  if (type.startsWith("task.") || type.startsWith("plan.") || type.startsWith("milestone.")) {
    return "tasks";
  }
  if (type === "tasks.prioritized" || type === "handoff.written") return "tasks";
  if (type.startsWith("pr.") || type.startsWith("gate.")) return "prs";
  if (type.startsWith("agent.") || type.startsWith("team.") || type === "account.signin") {
    return "team";
  }
  if (
    type.startsWith("action.") ||
    type === "approval.confirmed" ||
    type.startsWith("spec.") ||
    type === "prd.ingested"
  ) {
    return "approvals";
  }
  if (
    type.startsWith("access.") ||
    type === "network.blocked" ||
    type === "stack.domains.decided" ||
    type === "credential.issued" ||
    type === "tool.used"
  ) {
    return "access";
  }
  if (type.startsWith("message.")) return "messages";
  if (type === "usage.recorded" || type === "budget.warning" || type.startsWith("ratelimit.")) {
    return "cost";
  }
  return "system";
};

/**
 * The audit (§1.13, §1.19 "an audit view lists every permission grant, secret access request, merge and
 * emergency stop"): who approved what, what was granted or revoked, credentials issued, merges, reverts,
 * emergency stops and settings changes.
 */
export const AUDIT_TYPES: ReadonlySet<string> = new Set([
  "approval.confirmed",
  "action.resolved",
  "access.requested",
  "access.granted",
  "access.revoked",
  "credential.issued",
  "pr.merged",
  "task.reverted",
  "emergency.stop",
  "settings.changed",
  "stack.domains.decided",
]);

const str = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";

/** The agent an event is about, if any (for the agent filter and the actor line). */
export const agentOf = (e: AnyEvent): string | undefined => {
  const id = str(e.agentId);
  return id === "" ? undefined : id;
};

/** The task an event is about, if any (for the task filter and its link). */
export const taskOf = (e: AnyEvent): string | undefined => {
  const id = str(e.taskId);
  return id === "" ? undefined : id;
};

export interface Described {
  key: MessageKey;
  vars: Record<string, string | number>;
}

/**
 * One event in plain words: the message key (`ev.<type>`, in Hindi and English) and its values. A type
 * with no words of its own still reads as "event <type>".
 */
export const describeEvent = (raw: ClientEvent, keys: ReadonlySet<string>): Described => {
  const e = raw as AnyEvent;
  const vars: Record<string, string | number> = {};
  for (const name of [
    "taskId",
    "agentId",
    "milestoneId",
    "prNumber",
    "gate",
    "round",
    "from",
    "to",
    "kind",
    "value",
    "scope",
    "title",
    "name",
    "role",
    "status",
    "reason",
    "decision",
    "resolution",
    "fromId",
    "toId",
    "host",
    "tool",
    "level",
    "version",
    "strike",
    "branch",
    "source",
    "revertPrNumber",
    "action",
    "via",
  ]) {
    const v = e[name];
    if (typeof v === "string" || typeof v === "number") vars[name] = v;
  }
  if (e.type === "usage.recorded") {
    const usage = e.usage as { inputTokens?: number; outputTokens?: number } | undefined;
    vars.tokens = (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
  }
  if (e.type === "budget.warning") vars.spent = e.spentUsd.toFixed(2);
  if (e.type === "tasks.prioritized") vars.count = Array.isArray(e.taskIds) ? e.taskIds.length : 0;
  if (e.type === "stack.domains.decided" && Array.isArray(e.decisions)) {
    const decisions = e.decisions as { decision?: string }[];
    vars.allowed = decisions.filter((d) => d.decision === "allow").length;
    vars.denied = decisions.length - vars.allowed;
  }
  if (e.type === "plan.created") vars.count = Array.isArray(e.milestones) ? e.milestones.length : 0;
  const key = `ev.${e.type}`;
  if (keys.has(key)) return { key: key as MessageKey, vars };
  return { key: "ev.unknown", vars: { type: e.type } };
};

export interface TimelineFilter {
  /** Empty: every kind. */
  kinds: readonly Kind[];
  agent?: string;
  task?: string;
  audit: boolean;
}

/** Whether an event passes the filters. */
export const matches = (e: ClientEvent, filter: TimelineFilter): boolean => {
  const any = e as AnyEvent;
  if (filter.audit && !AUDIT_TYPES.has(e.type)) return false;
  if (filter.kinds.length > 0 && !filter.kinds.includes(kindOf(e.type))) return false;
  if (filter.agent !== undefined && agentOf(any) !== filter.agent && any.actor !== filter.agent) {
    return false;
  }
  if (filter.task !== undefined && taskOf(any) !== filter.task) return false;
  return true;
};

/** Events newest first, without duplicates (a live event may also arrive in a page). */
export const mergeEvents = (
  live: readonly ClientEvent[],
  pages: readonly ClientEvent[],
): ClientEvent[] => {
  const seen = new Set<number>();
  const out: ClientEvent[] = [];
  for (const e of [...live, ...pages].sort((a, b) => b.id - a.id)) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
};

/**
 * The events newer than `knownHead` (the newest one the list has): pages read backwards from the
 * newest until one reaches what the list has, so a burst of more than a page leaves no gap. At most
 * `maxPages`; `complete` false means older new events are still missing (the caller reads again later).
 */
export const readNewest = async (
  read: (
    before: number | undefined,
    limit: number,
  ) => Promise<{ events: ClientEvent[]; nextBefore: number | null }>,
  knownHead: number,
  pageSize: number,
  maxPages = 20,
): Promise<{ events: ClientEvent[]; nextBefore: number | null; complete: boolean }> => {
  const out: ClientEvent[] = [];
  let before: number | undefined;
  let nextBefore: number | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const got = await read(before, pageSize);
    out.push(...got.events);
    if (page === 0) nextBefore = got.nextBefore;
    const oldest = got.events.at(-1)?.id;
    // An empty list starts from the newest page; older ones are read as it scrolls.
    if (
      knownHead === 0 ||
      got.nextBefore === null ||
      oldest === undefined ||
      oldest <= knownHead + 1
    ) {
      return { events: out, nextBefore, complete: true };
    }
    before = got.nextBefore;
  }
  return { events: out, nextBefore, complete: false };
};
