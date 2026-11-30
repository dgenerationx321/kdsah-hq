import type { ActionKind } from "./events/ops.js";
import type { AgentId, MilestoneId, TaskId } from "./ids.js";
import type {
  AgentCli,
  AgentStateReason,
  AgentStatus,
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
