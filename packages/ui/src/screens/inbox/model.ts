import type {
  AccessRequestRow,
  ActionKind,
  ActionRow,
  EscalationPayload,
  GateRunRow,
  JsonValue,
  MilestoneReviewRow,
  PullRequestRow,
  TeamProposalRow,
} from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";

/** Pure reads and payload builders for the Inbox (P3-05 part B), so every decision is unit-tested. */

/** The nine kinds in the order the filter shows them: the four approval points first (§1.9). */
export const INBOX_KINDS: readonly ActionKind[] = [
  "spec",
  "team",
  "merge",
  "milestone",
  "question",
  "access",
  "escalation",
  "auth",
  "budget",
];

export type StatusFilter = "open" | "resolved" | "all";

export interface InboxFilter {
  status: StatusFilter;
  /** Empty: every kind. */
  kinds: readonly ActionKind[];
}

/** The Inbox list: one list, newest first, by status and kinds. */
export const inboxItems = (state: ProjectState, filter: InboxFilter): ActionRow[] =>
  Object.values(state.actions)
    .filter((a) => filter.status === "all" || a.status === filter.status)
    .filter((a) => filter.kinds.length === 0 || filter.kinds.includes(a.kind))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));

/** How many open items each kind has (the filter chips show it). */
export const openCounts = (state: ProjectState): Partial<Record<ActionKind, number>> => {
  const counts: Partial<Record<ActionKind, number>> = {};
  for (const a of Object.values(state.actions)) {
    if (a.status === "open") counts[a.kind] = (counts[a.kind] ?? 0) + 1;
  }
  return counts;
};

/**
 * Items whose only decision is "Done" (ADR 0051): budget and sign-in notices, and a watchdog escalation
 * (a stuck agent: what to do is the user's call elsewhere — help it, stop it, change the plan).
 */
export const isNotice = (action: ActionRow): boolean =>
  action.kind === "budget" ||
  action.kind === "auth" ||
  (action.kind === "escalation" && action.ref?.startsWith("watchdog:") === true);

/** A merge item for a revert PR (OQ-23, ADR 0042). */
export const isRevert = (action: ActionRow): boolean =>
  action.kind === "merge" && action.ref?.startsWith("revert:") === true;

/** The pull request an item is about, when HQ knows it. */
export const prOf = (state: ProjectState, action: ActionRow): PullRequestRow | undefined =>
  action.prNumber === undefined ? undefined : state.pullRequests[String(action.prNumber)];

/**
 * Each gate's latest run on a PR (checks first, then the review gates by name), so the merge and
 * escalation cards show where every gate stands.
 */
export const latestGateRuns = (state: ProjectState, prNumber: number): GateRunRow[] => {
  const latest = new Map<string, GateRunRow>();
  for (const run of Object.values(state.gateRuns)) {
    if (run.prNumber !== prNumber) continue;
    const seen = latest.get(run.gate);
    if (
      seen === undefined ||
      run.round > seen.round ||
      (run.round === seen.round && run.updatedAt > seen.updatedAt)
    ) {
      latest.set(run.gate, run);
    }
  }
  return [...latest.values()].sort((a, b) =>
    a.gate === "checks" ? -1 : b.gate === "checks" ? 1 : a.gate.localeCompare(b.gate),
  );
};

export const accessRequestOf = (
  state: ProjectState,
  action: ActionRow,
): AccessRequestRow | undefined =>
  Object.values(state.accessRequests).find((r) => r.actionId === action.id);

/** The proposal a team item is for: by its `proposal:<id>` ref, as the daemon finds it (ADR 0035). */
export const teamProposalOf = (
  state: ProjectState,
  action: ActionRow,
): TeamProposalRow | undefined => {
  const id = action.ref?.startsWith("proposal:") === true ? action.ref.slice(9) : undefined;
  return id === undefined ? undefined : state.teamProposals[id];
};

export const milestoneReviewOf = (
  state: ProjectState,
  action: ActionRow,
): MilestoneReviewRow | undefined =>
  Object.values(state.milestoneReviews).find((r) => r.actionId === action.id);

// --- payloads (what the daemon's parsers accept) ---------------------------------------------------

/**
 * The spec's answers (ADR 0039): each question's answer, its suggested default when left as is or
 * emptied. Every question is answered, so the lead never guesses.
 */
export const specAnswers = (
  questions: readonly { id: string; suggestedDefault: string }[],
  typed: Readonly<Record<string, string>>,
): { answers: Record<string, string> } => ({
  answers: Object.fromEntries(
    questions.map((q) => {
      const answer = (typed[q.id] ?? "").trim();
      return [q.id, answer === "" ? q.suggestedDefault : answer];
    }),
  ),
});

/** A send-back's comment (spec, team, milestone); undefined while empty. */
export const sendBack = (comment: string): { comment: string } | undefined => {
  const text = comment.trim();
  return text === "" ? undefined : { comment: text };
};

/** One role of an edited team (ADR 0035): its count, CLI, tier and optional names; `keep` false removes it. */
export interface TeamRoleEdit {
  role: string;
  keep: boolean;
  count: number;
  cli: "claude" | "codex";
  modelTier?: "small" | "medium" | "large";
  /** One name per agent, or empty to let HQ name them. */
  names: string[];
}

/** The proposal's roles as edit rows, as the lead proposed them. */
export const teamEditRows = (proposal: TeamProposalRow): TeamRoleEdit[] =>
  proposal.proposal.agents.map((a) => ({
    role: a.role,
    keep: true,
    count: a.count,
    cli: a.cli,
    ...(a.modelTier === undefined ? {} : { modelTier: a.modelTier }),
    names: [],
  }));

/**
 * The `edit` payload (`TeamEditPayloadSchema`): kept roles only; names only when one is given per agent
 * (all blank: HQ names them). Undefined when nothing would be kept.
 */
export const teamEditPayload = (rows: readonly TeamRoleEdit[]): JsonValue | undefined => {
  const agents = rows
    .filter((r) => r.keep)
    .map((r) => {
      const names = r.names.slice(0, r.count).map((n) => n.trim());
      const named = names.length === r.count && names.every((n) => n !== "");
      return {
        role: r.role,
        count: r.count,
        cli: r.cli,
        ...(r.modelTier === undefined ? {} : { modelTier: r.modelTier }),
        ...(named ? { names } : {}),
      };
    });
  return agents.length === 0 ? undefined : { agents };
};

const filled = (r: TeamRoleEdit): string[] =>
  r.names.slice(0, r.count).filter((n) => n.trim() !== "");

/** Every agent of a kept role has a name. */
const namesGiven = (r: TeamRoleEdit): boolean => r.keep && filled(r).length === r.count;

/** Kept roles where some agents have names and some do not: give each a name, or none. */
export const incompleteNames = (rows: readonly TeamRoleEdit[]): string[] =>
  rows
    .filter((r) => r.keep && filled(r).length > 0 && filled(r).length < r.count)
    .map((r) => r.role);

/** Whether the edit rows differ from the proposal (an unchanged edit is an approval). */
export const teamEdited = (proposal: TeamProposalRow, rows: readonly TeamRoleEdit[]): boolean => {
  const before = teamEditRows(proposal);
  return rows.some((r, i) => {
    const b = before[i];
    return (
      b === undefined ||
      !r.keep ||
      r.count !== b.count ||
      r.cli !== b.cli ||
      r.modelTier !== b.modelTier ||
      namesGiven(r)
    );
  });
};

export type AccessScope = "hour" | "agent" | "project";

/** An access approval: how long to allow it (§1.7). */
export const accessPayload = (scope: AccessScope): { scope: AccessScope } => ({ scope });

/** An escalation's choice (ADR 0041, `EscalationPayloadSchema`); a send-back needs its note. */
export const escalationPayload = (
  choice: EscalationPayload["choice"],
  note: string,
): JsonValue | undefined => {
  const text = note.trim();
  if (choice === "merge_anyway") return { choice };
  if (choice === "send_back") return text === "" ? undefined : { choice, note: text };
  return text === "" ? { choice } : { choice, note: text };
};
