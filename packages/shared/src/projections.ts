import type { AccessKind, AccessScope } from "./events/access.js";
import type { GateReport } from "./events/common.js";
import type { ActionKind } from "./events/ops.js";
import type { AgentId, MilestoneId, TaskId } from "./ids.js";
import type { WorkerRole } from "./plan-fields.js";
import type { HqEventOf } from "./events/index.js";
import type { ProposeTeamInput } from "./mcp.js";
import type { ProjectSettings } from "./config/project-settings.js";
import type {
  AgentCli,
  AgentStateReason,
  AgentStatus,
  GateKind,
  MessageKind,
  ModelTier,
  PrState,
  RoleId,
  SandboxMode,
  Size,
  TaskStatus,
} from "./states.js";

/**
 * Projection rows (§1.5 tables, kept in memory by core). They live here so the UI and office can use
 * them while importing only `shared` (§2.2 rule).
 */

/** One task (§1.5 `tasks`), kept in memory and written through to the table. */
export interface TaskRow {
  id: TaskId;
  milestoneId: MilestoneId;
  title: string;
  body: string;
  role: RoleId;
  files: string[];
  needs: TaskId[];
  shared: string[];
  size: Size;
  acceptance: string[];
  /** HLD/LLD sections it implements (ADR 0025); absent for tasks made before Phase 2. */
  implements?: string[];
  /** Why an L task stays whole (ADR 0025). */
  sizeReason?: string;
  /** A reverted task waits for this revert PR to be merged before it is assigned again (ADR 0042). */
  revertPr?: number;
  /** Not from the plan: the setup wizard's test run (OQ-32, ADR 0067), the lead's one task. */
  origin?: "setup-test-run";
  status: TaskStatus;
  /** Where a `blocked` task returns to. */
  blockedFrom?: TaskStatus;
  assignee?: AgentId;
  branch?: string;
  prNumber?: number;
  rounds: number;
  createdAt: string;
  updatedAt: string;
}

export type TasksState = Readonly<Record<string, TaskRow>>;

/** One agent (§1.5 `agents`). `tokenHash` is a SHA-256 of the agent token, never the token. */
export interface AgentRow {
  id: AgentId;
  name: string;
  role: RoleId;
  cli: AgentCli;
  modelTier?: ModelTier;
  sandboxMode: SandboxMode;
  accountId?: string;
  status: AgentStatus;
  reason?: AgentStateReason;
  resetAt?: string;
  sessionId?: string;
  tokenHash: string;
  createdAt: string;
  stoppedAt?: string;
}

export type AgentsState = Readonly<Record<string, AgentRow>>;

/** One pull request (§1.5 `pull_requests`). The git provider is the truth; this mirrors it. */
export interface PullRequestRow {
  number: number;
  taskId?: TaskId;
  branch: string;
  title: string;
  state: PrState;
  headSha: string;
  mergeSha?: string;
  /** The head HQ's checks last ran on; a different head still has to be checked. */
  checkedSha?: string;
  openedAt: string;
  updatedAt: string;
}

export type PullRequestsState = Readonly<Record<string, PullRequestRow>>;

/** An agent as shown to clients: the token hash stays inside the daemon. */
export type AgentView = Omit<AgentRow, "tokenHash">;

/** One Inbox item (§1.5 `action_items`): opened by `action.created`, closed once by `action.resolved`. */
export interface ActionRow {
  id: string;
  kind: ActionKind;
  title: string;
  body?: string;
  agentId?: AgentId;
  taskId?: TaskId;
  prNumber?: number;
  ref?: string;
  status: "open" | "resolved";
  resolution?: "approved" | "edited" | "denied" | "answered";
  createdAt: string;
  resolvedAt?: string;
}

export type ActionsState = Readonly<Record<string, ActionRow>>;

/** One message (§1.5 `messages`, §1.12 structured messages): queued until delivered once. */
export interface MessageRow {
  id: string;
  threadId: string;
  /** An agent id, `lead`, `user` or `hq`. */
  fromId: string;
  toId: string;
  kind: MessageKind;
  body: string;
  at: string;
  deliveredAt?: string;
  /** The agent that received it (for `lead`, the lead's agent id). */
  deliveredTo?: AgentId;
  deliveredVia?: "check_inbox" | "stop_hook";
  /** The id of the `message.sent` event: the order messages were sent in, even within a millisecond. */
  seq: number;
}

export type MessagesState = Readonly<Record<string, MessageRow>>;

/** A `request_access` call (§1.7, ADR 0007) and what the user decided. */
export interface AccessRequestRow {
  id: string;
  actionId: string;
  agentId: AgentId;
  taskId?: TaskId;
  kind: AccessKind;
  value: string;
  reason: string;
  status: "pending" | "granted" | "denied";
  grantId?: string;
  requestedAt: string;
  decidedAt?: string;
}

export type AccessRequestsState = Readonly<Record<string, AccessRequestRow>>;

/** A grant (§1.7): active until revoked; one-hour grants are revoked by the expiry sweeper. */
export interface GrantRow {
  id: string;
  requestId?: string;
  kind: AccessKind;
  value: string;
  scope: AccessScope;
  /** Absent only for project-wide grants. */
  agentId?: AgentId;
  expiresAt?: string;
  status: "active" | "revoked";
  revokedReason?: "expired" | "user";
  grantedAt: string;
  revokedAt?: string;
}

export type GrantsState = Readonly<Record<string, GrantRow>>;

/** A request an agent's proxy or sandbox refused (§1.7 Visibility, ADR 0057), by its event id. */
export interface NetworkBlockedRow {
  id: number;
  agentId: AgentId;
  host: string;
  port?: number;
  via: "proxy" | "sbx";
  at: string;
}

export type NetworkBlockedState = Readonly<Record<string, NetworkBlockedRow>>;

/** A detected stack domain the user decided on (OQ-20, ADR 0065), keyed by domain. */
export interface StackDomainRow {
  stackId: string;
  status: "allowed" | "denied";
  decidedAt: string;
}
export type StackDomainsState = Readonly<Record<string, StackDomainRow>>;

/** A milestone (§1.5 `milestones`, §1.9): created with the plan, completed once. */
export interface MilestoneRow {
  id: MilestoneId;
  title: string;
  position: number;
  acceptance: string[];
  /** What the milestone delivers (ADR 0025); absent for plans made before Phase 2. */
  goal?: string;
  status: "open" | "completed";
  completedAt?: string;
}

export type MilestonesState = Readonly<Record<string, MilestoneRow>>;

/** Where an agent is in its first CLI login (§1.6 "Sign in agents" queue), from `account.signin`. */
export interface SigninRow {
  agentId: AgentId;
  accountId: string;
  status: "needed" | "started" | "done" | "failed";
  detail?: string;
  at: string;
}

export type SigninsState = Readonly<Record<string, SigninRow>>;

/** A milestone of the lead's draft plan (ADR 0025). */
export interface DraftMilestone {
  id: MilestoneId;
  title: string;
  goal: string;
  acceptance: string[];
  position: number;
}

/** A task of the lead's draft plan (ADR 0025): what `task.created` will carry once approved. */
export interface DraftTask {
  id: TaskId;
  milestoneId: MilestoneId;
  title: string;
  body: string;
  role: WorkerRole;
  files: string[];
  needs: TaskId[];
  size: "S" | "M" | "L";
  acceptance: string[];
  shared: string[];
  implements: string[];
  sizeReason?: string;
}

export type DraftMilestonesState = Readonly<Record<string, DraftMilestone>>;
/** The tasks of the plan the lead is building: nothing in it is scheduled until the user approves it (§1.9). */
export type DraftTasksState = Readonly<Record<string, DraftTask>>;

/** The lead's order for ready tasks (ADR 0027): rank 0 is first; unlisted tasks have none. */
export interface PriorityRow {
  id: TaskId;
  rank: number;
}
export type PrioritiesState = Readonly<Record<string, PriorityRow>>;

/** One gate run on a PR (ADR 0030): HQ's checks or a review gate's request and its report. */
export interface GateRunRow {
  runId: string;
  prNumber: number;
  gate: GateKind;
  round: number;
  /** The gate agent it went to (review gates). */
  agentId?: AgentId;
  /** The PR head it is about (review gates). */
  headSha?: string;
  status: "running" | "passed" | "failed" | "cancelled";
  report?: GateReport;
  /** A failed run that no longer counts toward the gate's rounds: the user sent the PR back (ADR 0041). */
  reset?: true;
  startedAt: string;
  updatedAt: string;
}
export type GateRunsState = Readonly<Record<string, GateRunRow>>;

/** Per agent, what the watchdog needs (ADR 0031): its last own activity and the current strike. */
export interface WatchdogRow {
  agentId: AgentId;
  /** The last event the agent recorded itself (hooks, Team MCP). */
  lastActivityAt: string;
  /** 0 after activity; 1–3 after each `watchdog.stuck`. */
  strike: 0 | 1 | 2 | 3;
  strikeAt?: string;
}
export type WatchdogState = Readonly<Record<string, WatchdogRow>>;

/** Tokens and spend for one agent, task, day (UTC) or the whole project (ADR 0032). */
export interface CostRow {
  key: string;
  kind: "agent" | "task" | "day" | "model" | "project";
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  /** Spend by agents in API mode: what budgets count. */
  apiUsd: number;
  /** What subscription-mode usage would cost at API prices. */
  equivalentUsd: number;
  /** Tokens of models with no price in the table (their cost is unknown, never guessed). */
  unpricedTokens: number;
}
export type CostsState = Readonly<Record<string, CostRow>>;

/** Where each transcript was last read up to, and by which agent (ADR 0032); keyed by its path. */
export interface UsageOffsetRow {
  agentId: AgentId;
  transcriptPath: string;
  offset: number;
}
export type UsageOffsetsState = Readonly<Record<string, UsageOffsetRow>>;

/**
 * The highest task number ever drafted or created per milestone (ADR 0025 numbering): the next task is
 * one more, so a removed draft's id never comes back.
 */
export interface TaskNumberRow {
  milestoneId: MilestoneId;
  highest: number;
}
export type TaskNumbersState = Readonly<Record<string, TaskNumberRow>>;

/** A team proposal (§1.9, ADR 0035) and where its approval stands. */
export interface TeamProposalRow {
  proposalId: string;
  actionId: string;
  proposal: ProposeTeamInput;
  status: "open" | "approved" | "sent_back";
  proposedAt: string;
  resolvedAt?: string;
  /** The id of its `team.approved` event: the `plan.created` right after it is this approval's plan. */
  approvedEventId?: number;
  /** The milestones this approval created, in the order of `estimate.tokensByMilestone` (ADR 0055). */
  milestoneIds?: string[];
}
export type TeamProposalsState = Readonly<Record<string, TeamProposalRow>>;

/**
 * A change to an approved task that has not started, waiting for the plan-change approval (ADR 0036):
 * the merged field changes, or a cancellation. The scheduler holds the task while it waits.
 */
export interface PlanChangeRow {
  taskId: TaskId;
  changes: Partial<
    Pick<
      TaskRow,
      | "title"
      | "body"
      | "files"
      | "needs"
      | "size"
      | "acceptance"
      | "shared"
      | "implements"
      | "sizeReason"
    >
  > & { role?: WorkerRole };
  cancel?: true;
  reason: string;
}
export type PlanChangesState = Readonly<Record<string, PlanChangeRow>>;

/** The team as last approved (ADR 0035, 0037): what hiring reconciles the agents with. */
export interface ApprovedTeamRow {
  proposalId: string;
  agents: HqEventOf<"team.approved">["agents"];
  approvedAt: string;
}
export type ApprovedTeamState = Readonly<Record<string, ApprovedTeamRow>>;

/** The project's input and spec (ADR 0039), under `current`. */
export interface SpecRow {
  /** Documents the user gave, in HQ's home (relative to the project's folder there). */
  inputs: { path: string; source: "pdf" | "markdown" | "paste"; sha256: string }[];
  status: "none" | "waiting" | "approved" | "sent_back";
  version: number;
  path?: string;
  actionId?: string;
  questions: { id: string; question: string; suggestedDefault: string }[];
}
export type SpecState = Readonly<Record<string, SpecRow>>;

/** The project's settings (ADR 0043), under `current`. */
export interface SettingsRow {
  settings: ProjectSettings;
  source: "file" | "user";
  /** The committed files' settings hash last seeded or accepted; undefined: never accepted. */
  fileHash?: string;
  changedAt: string;
}
export type SettingsState = Readonly<Record<string, SettingsRow>>;

/** Whether the project runs (ADR 0049), under `current`; no row: active since it was created. */
export interface ProjectStatusRow {
  status: "active" | "paused";
  /** Why it is paused; absent while active. */
  reason?: "user" | "emergency" | "budget";
  since: string;
}
export type ProjectStatusState = Readonly<Record<string, ProjectStatusRow>>;

/** A milestone's review (ADR 0040): asked for when its tasks are done, then approved or sent back. */
export interface MilestoneReviewRow {
  milestoneId: MilestoneId;
  status: "ready" | "waiting" | "sent_back" | "approved";
  version: number;
  path?: string;
  actionId?: string;
}
export type MilestoneReviewsState = Readonly<Record<string, MilestoneReviewRow>>;
