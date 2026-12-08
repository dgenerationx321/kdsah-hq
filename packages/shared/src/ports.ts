import type { NotifyEvent } from "./config/settings-json.js";
import type {
  Usage,
  GateReport,
  HqEvent,
  HqEventType,
  StoredEvent,
  EventRow,
  NewEventRow,
} from "./events/index.js";
import type { Actor, AgentId, TaskId } from "./ids.js";
import type {
  AgentCli,
  AgentStatus,
  GateKind,
  GitProviderKind,
  ModelTier,
  PrState,
  RoleId,
  SandboxMode,
} from "./states.js";

/**
 * Interfaces between packages (full-project.md §2.2, §1.6, §1.11). `core` does no I/O except
 * through these; `daemon` wires real adapters; tests inject fakes. Data types are as small as the
 * spec supports and grow in the phase that first uses them.
 */

// ---------------------------------------------------------------- data types

/** An `agents` row (§1.5) without its token hash. */
export interface Agent {
  id: AgentId;
  name: string;
  role: RoleId;
  cli: AgentCli;
  modelTier?: ModelTier;
  sandboxMode: SandboxMode;
  accountId?: string;
  status: AgentStatus;
  createdAt: string;
  stoppedAt?: string;
}

export interface PR {
  number: number;
  branch: string;
  title: string;
  body?: string;
  state: PrState;
  headSha: string;
  /** Set once merged, so HQ can record `pr.merged` from the provider (§2.5). */
  mergeSha?: string;
  url?: string;
  updatedAt: string;
}
export type PullRequest = PR;

export interface Review {
  author: string;
  state: "approved" | "changes_requested" | "commented";
  body?: string;
}

/** One file of a PR's diff (ADR 0051). `patch` is left out for a binary file or one too big to show. */
export interface PrDiffFile {
  path: string;
  /** The old path of a renamed file. */
  previousPath?: string;
  status: "added" | "modified" | "removed" | "renamed";
  additions: number;
  deletions: number;
  /** The unified diff hunks of this file. */
  patch?: string;
}

/**
 * What merging a PR at exactly `head` brings in, against its merge base with the default branch (ADR
 * 0051): the diff the merge approval confirms. `truncated`: files or patches were left out (limits).
 */
export interface PrDiff {
  base: string;
  head: string;
  files: PrDiffFile[];
  truncated: boolean;
}

/** Limits on a PR diff, so a huge PR cannot flood the browser (ADR 0051). */
export const PR_DIFF_LIMITS = {
  maxFiles: 300,
  maxPatchBytes: 64 * 1024,
  maxTotalPatchBytes: 1024 * 1024,
} as const;

export interface CheckStatus {
  state: "none" | "pending" | "success" | "failure";
}

/** Result of HQ's own lint/typecheck/test/build run (§1.12). */
export interface CheckResult {
  ok: boolean;
  report: GateReport;
  /**
   * HQ could not run the checks (its own fault: the clone, git, the author gone, a crash): not a verdict
   * on the PR, so nothing is recorded and the run is retried (ADR 0029).
   */
  error?: string;
}

export interface Assignment {
  taskId: TaskId;
  agentId: AgentId;
}

export interface WatchdogAction {
  kind: "nudge" | "restart" | "escalate";
  agentId: AgentId;
  taskId?: TaskId;
}

export interface SandboxHandle {
  agentId: AgentId;
  mode: SandboxMode;
  workspace: string;
  /** Extra environment the sandbox gives the agent's session (Lite: its proxy; never secrets, ADR 0018). */
  env?: Record<string, string>;
  /**
   * For a sandbox that runs the agent itself (sbx): turns the CLI's launch command and the session
   * environment into the host command the session host runs (ADR 0019).
   */
  wrap?: (command: string[], env: Record<string, string>) => string[];
}

/** Pointer to a secret in the OS keychain or sbx secret store; never the secret itself. */
export type SecretRef = string & { readonly __brand: "SecretRef" };

export const HOOK_NAMES = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Notification",
  "Stop",
  "SessionEnd",
] as const;
export type HookName = (typeof HOOK_NAMES)[number];

export interface HookEvent {
  hook: HookName;
  agentId: AgentId;
  payload: unknown;
}

export interface RateLimitInfo {
  resetAt?: string;
}

/**
 * Something to tell the user away from the browser (§1.18 "Sent"; ADR 0062). `event` is the kind the
 * user can turn off; `link` is a path in the local UI (never a token: the page asks for it, §3 hand-off).
 */
export interface Notification {
  projectId: string;
  projectName: string;
  kind: "action" | "alert";
  event: NotifyEvent;
  title: string;
  body: string;
  actionId?: string;
  link?: string;
  /** Whether the project runs now, so the message offers the right pause or resume button. */
  projectStatus: "active" | "paused";
}

/**
 * What the user can do from a notification (§1.18): pause or resume a project, or stop every agent.
 * Never an approval: those happen in the browser with the passkey (ADR 0011).
 */
export type NotificationAction =
  | { kind: "pause"; projectId: string }
  | { kind: "resume"; projectId: string }
  | { kind: "emergency-stop"; projectId: string }
  /** Every agent in every project (§2.3 `POST /api/emergency-stop`, ADR 0031). */
  | { kind: "emergency-stop-all" };

// ---------------------------------------------------------------- core ports

export interface EventStore {
  append(e: HqEvent, meta: { actor: Actor; at?: string }): StoredEvent;
  appendMany(es: HqEvent[], meta: { actor: Actor }): StoredEvent[];
  since(id: number, filter?: EventFilter): Iterable<StoredEvent>;
  subscribe(fn: (e: StoredEvent) => void): () => void;
}

export interface Projection<S> {
  name: string;
  apply(state: S, e: StoredEvent): S;
  snapshotEvery: number;
}

export interface Scheduler {
  tick(now: Date): Assignment[];
}

export interface GateRunner {
  /** `signal`: abort the run (a newer push replaced it, or HQ is stopping). */
  runChecks(pr: PullRequest, signal?: AbortSignal): Promise<CheckResult>;
  dispatch(pr: PullRequest, gates: GateKind[]): void;
  /** Stops every run in progress (the daemon or the project is stopping). */
  close?(): void;
}

export interface Watchdog {
  scan(now: Date): WatchdogAction[];
}

/** Filter for reading events back (§2.2 `since`). */
export interface EventFilter {
  types?: HqEventType[];
  taskId?: string;
}

/** A projection snapshot row (ADR 0002). */
export interface SnapshotRow {
  projection: string;
  lastEventId: number;
  version: number;
  state: string;
  at: string;
}

/** Storage seam under the event store (CLAUDE.md "storage adapter"); SQLite lives in daemon. */
export interface EventStorage {
  transaction<T>(fn: () => T): T;
  insertEvents(rows: readonly NewEventRow[]): EventRow[];
  /** Rows with id > afterId, ascending, at most `limit` of them (the event store pages through). */
  readSince(afterId: number, filter: EventFilter, limit: number): EventRow[];
  getSnapshot(projection: string): SnapshotRow | undefined;
  putSnapshot(row: SnapshotRow): void;
}

/** Time, ids and randomness come from ports so core stays deterministic in tests. */
export interface Clock {
  now(): Date;
}

export interface IdGen {
  next(): string;
}

export interface Random {
  bytes(length: number): Uint8Array;
}

type LogFn = (obj: Record<string, unknown> | string, msg?: string) => void;

/** A pino-compatible subset, so core can log without importing pino. */
export interface Logger {
  debug: LogFn;
  info: LogFn;
  warn: LogFn;
  error: LogFn;
  child(bindings: Record<string, unknown>): Logger;
}

// ---------------------------------------------------------------- adapter ports

export interface AgentAdapter {
  /** Real CLIs, plus "fake" for scenario tests only (ADR 0001). */
  id: AgentCli | "fake";
  /**
   * Workspace-relative files the adapter generates; listed in `.git/info/exclude` (§2.6). The adapter
   * also makes its CLI read HQ's role file, `.kdsah-hq-role.md` (ADR 0014).
   */
  readonly generatedFiles: readonly string[];
  /**
   * Workspace-relative folder the CLI reads skills from (§1.10.1, ADR 0028): `.claude/skills` for
   * Claude Code, `.agents/skills` for Codex. HQ copies each resolved skill into `<skillsDir>/<name>/`.
   */
  readonly skillsDir: string;
  launchCommand(agent: Agent): string[];
  writeConfig(agent: Agent, workspace: string): Promise<void>;
  /**
   * Whether a session that has not reported in is held by something `writeConfig` set up outside the
   * workspace and that has since been undone (Claude Code's folder trust, ADR 0075): a restart, which
   * writes the config again, frees it. Absent: never.
   */
  startBlocked?(agent: Agent, workspace: string): boolean;
  /** Undoes what `writeConfig` set up outside the workspace (when the agent is removed). */
  removeConfig?(agent: Agent, workspace: string): Promise<void>;
  /** New usage after `sinceOffset`, and the offset to resume from (§1.14, ADR 0015). */
  parseUsage(transcriptPath: string, sinceOffset: number): { usage: Usage[]; nextOffset: number };
  isAuthError(signal: HookEvent | string): boolean;
  isRateLimited(signal: HookEvent | string): RateLimitInfo | null;
  /**
   * The CLI reports usage limits only in its terminal (Codex): HQ then checks the last lines of each
   * turn's output too (ADR 0033). Others are read from their hooks only — code and test output shown
   * in the terminal must never pause anyone.
   */
  readonly limitsInOutput?: boolean;
}

export interface SandboxAdapter {
  mode: SandboxMode;
  create(agent: Agent, workspace: string): Promise<SandboxHandle>;
  applyNetwork(agent: Agent, allow: string[]): Promise<void>;
  setSecret(
    scope: "global" | { agentId: string },
    name: string,
    valueRef: SecretRef,
  ): Promise<void>;
  stop(agent: Agent): Promise<void>;
  destroy(agent: Agent): Promise<void>;
  /**
   * For a session that outlived the daemon (tmux): re-attach the sandbox to it as it was (Lite: reopen
   * the recorded proxy port). false: it cannot, and the session must restart (ADR 0018).
   */
  reattach?(agent: Agent, workspace: string): Promise<boolean>;
}

export type SessionHostKind = "tmux" | "pty" | "process";

/** Where an agent's terminal session runs (§1.6, §2.2, ADR 0012). */
export interface SessionHost {
  readonly kind: SessionHostKind;
  /** Whether sessions keep running when the daemon stops (tmux: yes; node-pty: no). */
  readonly survivesRestart: boolean;
  start(agent: Agent, cmd: string[], cwd: string, env: Record<string, string>): Promise<void>;
  /** Only the fixed wake nudge (`WAKE_NUDGE`); any other text throws VALIDATION_FAILED. */
  write(agentId: string, text: string): void;
  onOutput(agentId: string, fn: (chunk: string) => void): () => void;
  /** The tail of the session's output log (at most `maxBytes`, from a line start); "" if none. */
  recentOutput(agentId: string, maxBytes: number): Promise<string>;
  isAlive(agentId: string): Promise<boolean>;
  kill(agentId: string): Promise<void>;
}

/**
 * Every agent terminal's size (ADR 0012, ADR 0053): the session (tmux, node-pty), the daemon's mirror
 * and the browser's view use the same columns and rows, so a TUI's cursor moves land where it meant.
 */
export const TERMINAL_SIZE = { cols: 200, rows: 50 } as const;

export interface GitProvider {
  /** Real providers, plus "local" (a bare repo) for tests only (ADR 0001). */
  kind: GitProviderKind | "local";
  checkAccess(): Promise<{
    canPush: boolean;
    canOpenPR: boolean;
    defaultBranch: string;
    protected: boolean;
  }>;
  protectDefaultBranch(): Promise<void>;
  createPullRequest(i: { branch: string; title: string; body: string }): Promise<PR>;
  listPullRequests(since?: string): Promise<PR[]>;
  /**
   * PRs of any state whose head is `branch` in this repository (not a fork's branch of the same name);
   * one cheap call (`open_pr`, ADR 0066). Absent: callers filter `listPullRequests()`.
   */
  pullRequestsForBranch?(branch: string): Promise<PR[]>;
  getReviews(n: number): Promise<Review[]>;
  getChecks(n: number): Promise<CheckStatus>;
  /** Merges the PR; `expectedHead`: refused if the PR's head is any other commit (ADR 0020). */
  merge(n: number, expectedHead?: string): Promise<void>;
  /**
   * The same provider with every call counted as the user's own action (a rate reserve is kept for
   * them, ADR 0020); absent: one budget for everything.
   */
  forUserAction?(): GitProvider;
  revert(n: number): Promise<PR>;
  /** The PR's diff at exactly `head` (ADR 0051); refused if the provider does not know that commit. */
  diff(n: number, head: string): Promise<PrDiff>;
}

export interface Notifier {
  send(n: Notification): Promise<void>;
  onAction(fn: (a: NotificationAction) => void): void;
}

/**
 * OS keychain or sbx secret store (§2.2). Values are never read back into the UI or logs; `get` is for
 * HQ itself only (the git credential helper, provider calls, sbx secrets — ADR 0010).
 */
export interface SecretStore {
  put(ref: SecretRef, value: string): Promise<void>;
  has(ref: SecretRef): Promise<boolean>;
  get(ref: SecretRef): Promise<string | undefined>;
  delete(ref: SecretRef): Promise<void>;
}
