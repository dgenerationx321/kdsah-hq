import { z } from "zod";
import { HQ_ERROR_CODES } from "./errors.js";
import { AgentIdSchema, OpaqueIdSchema, ProjectIdSchema, Sha256Schema } from "./ids.js";
import { ProjectSettingsSchema, type ProjectSettings } from "./config/project-settings.js";
import { NotificationSettingsSchema, type NotificationSettings } from "./config/settings-json.js";
import { SandboxModeSchema, type SandboxMode, type TaskStatus } from "./states.js";
import { JsonValueSchema, StackDomainDecisionSchema, type StoredEvent } from "./events/index.js";
import type {
  AccessRequestRow,
  ActionRow,
  AgentView,
  ApprovedTeamRow,
  CostsState,
  DraftMilestonesState,
  DraftTasksState,
  GateRunsState,
  GrantRow,
  NetworkBlockedState,
  StackDomainsState,
  MessageRow,
  MilestoneReviewsState,
  MilestonesState,
  PlanChangesState,
  PrioritiesState,
  PullRequestRow,
  SettingsRow,
  ProjectStatusRow,
  SigninsState,
  SpecRow,
  TaskRow,
  TeamProposalsState,
  WatchdogState,
} from "./projections.js";
import type { SessionHostKind } from "./ports.js";

/** HTTP bodies and WebSocket messages used in Phase 0 (§2.3). */

/** Absolute local path on macOS, Linux or Windows (drive letter or UNC). */
const AbsolutePathSchema = z
  .string()
  .refine((p) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\"), {
    error: "must be an absolute path",
  });

/** `POST /api/projects`. Cloning from a URL arrives with Phase 1. */
export const RegisterProjectBodySchema = z.strictObject({
  path: AbsolutePathSchema,
  /** Answer to a `PROJECT_REMOTE_EXISTS` conflict. */
  onRemoteExists: z.enum(["open-existing", "create-new"]).optional(),
});
export type RegisterProjectBody = z.infer<typeof RegisterProjectBodySchema>;

/** 409 body when another folder already uses the same remote (§1.4). */
export const RegisterProjectConflictSchema = z.strictObject({
  code: z.literal("PROJECT_REMOTE_EXISTS"),
  message: z.string(),
  existingId: ProjectIdSchema,
  options: z.tuple([z.literal("open-existing"), z.literal("create-new")]),
});
export type RegisterProjectConflict = z.infer<typeof RegisterProjectConflictSchema>;

/** A decision on an Inbox item. */
export const ResolveDecisionSchema = z.enum(["approve", "edit", "deny", "answer"]);
export type ResolveDecision = z.infer<typeof ResolveDecisionSchema>;

/** `POST /api/projects/:id/actions/:actionId` — resolve an Inbox item. */
export const ResolveActionBodySchema = z.strictObject({
  decision: ResolveDecisionSchema,
  payload: JsonValueSchema.optional(),
  /** The passkey confirmation for exactly this decision (ADR 0011). */
  approval: z.lazy(() => ApprovalProofSchema).optional(),
});
export type ResolveActionBody = z.infer<typeof ResolveActionBodySchema>;

/** The payload of `decision: answer` for an `ask_user` question (§1.8). */
export const AnswerPayloadSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1, { error: "must not be empty" })
    .max(4000, { error: "must be at most 4000 characters" }),
});
export type AnswerPayload = z.infer<typeof AnswerPayloadSchema>;

/** The PRD upload's limits (§2.3, ADR 0039): the schema, the route's body limit and the UI share them. */
export const PRD_UPLOAD_LIMITS = {
  maxDocuments: 10,
  maxName: 120,
  /** One document's content (a PDF as base64). */
  maxContent: 14_000_000,
  /** The request body in bytes (PDFs arrive as base64 inside JSON: about 10 MB of documents). */
  maxBodyBytes: 16 * 1024 * 1024,
} as const;

/** `POST /api/projects/:id/prd` (§2.3, P2-06): the documents the lead works from. */
export const PrdUploadBodySchema = z.strictObject({
  documents: z
    .array(
      z.strictObject({
        name: z
          .string()
          .trim()
          .min(1, { error: "must not be empty" })
          .max(PRD_UPLOAD_LIMITS.maxName, { error: "must be at most 120 characters" }),
        /** `pdf`: the file as base64; `markdown` and `paste`: the text. */
        kind: z.enum(["markdown", "paste", "pdf"]),
        content: z
          .string()
          .min(1, { error: "must not be empty" })
          .max(PRD_UPLOAD_LIMITS.maxContent, { error: "must be at most about 10 MB" }),
      }),
    )
    .min(1, { error: "must have at least one document" })
    .max(PRD_UPLOAD_LIMITS.maxDocuments, { error: "must have at most 10 documents" }),
});
export type PrdUploadBody = z.infer<typeof PrdUploadBodySchema>;

/** The payload of `decision: approve` on the spec item: the user's answers by question id (ADR 0039). */
export const SpecApprovalPayloadSchema = z.strictObject({
  answers: z
    .record(
      z.string().regex(/^Q\d{1,3}$/, { error: "must be a question id like Q1" }),
      z.string().trim().min(1, { error: "must not be empty" }).max(2000, {
        error: "must be at most 2000 characters",
      }),
    )
    .default({}),
});
export type SpecApprovalPayload = z.infer<typeof SpecApprovalPayloadSchema>;

/**
 * The payload of `decision: answer` on an escalation item (ADR 0041, OQ-22): send the PR back with a note
 * (its gate rounds start again), merge it anyway (the merge item opens, recorded as overriding the gate),
 * or abandon the task (cancelled, branch kept).
 */
export const EscalationPayloadSchema = z.discriminatedUnion("choice", [
  z.strictObject({
    choice: z.literal("send_back"),
    note: z
      .string()
      .trim()
      .min(1, { error: "must say what to change" })
      .max(3000, { error: "must be at most 3000 characters" }),
  }),
  z.strictObject({ choice: z.literal("merge_anyway") }),
  z.strictObject({
    choice: z.literal("abandon"),
    note: z
      .string()
      .trim()
      .min(1, { error: "must not be empty" })
      .max(3000, { error: "must be at most 3000 characters" })
      .optional(),
  }),
]);
export type EscalationPayload = z.infer<typeof EscalationPayloadSchema>;

/** An agent's display name, as `agent.hired` carries it. */
const AgentNameSchema = z
  .string()
  .trim()
  .min(1, { error: "must not be empty" })
  .max(40, { error: "must be at most 40 characters" });

/**
 * The payload of `decision: edit` on a team item (§1.9 "Edit (count, CLI, model, names, remove a role)";
 * ADR 0035): the proposal's roles to keep, each with its count, CLI, model tier and optional names (one
 * per agent). A role left out is removed; a role the proposal did not have cannot be added.
 */
export const TeamEditPayloadSchema = z.strictObject({
  agents: z
    .array(
      z
        .strictObject({
          role: z.string().min(1).max(40),
          count: z.number().int().min(1).max(4),
          cli: z.enum(["claude", "codex"]),
          modelTier: z.enum(["small", "medium", "large"]).optional(),
          names: z.array(AgentNameSchema).max(4).optional(),
        })
        .refine((a) => a.names === undefined || a.names.length === a.count, {
          path: ["names"],
          error: "must give one name per agent (as many as count)",
        }),
    )
    .min(1, { error: "must keep at least one role" })
    .refine((agents) => new Set(agents.map((a) => a.role)).size === agents.length, {
      error: "must list each role once",
    }),
});
export type TeamEditPayload = z.infer<typeof TeamEditPayloadSchema>;

/** The payload of `decision: deny` on a team item: send it back to the lead with a comment (§1.9). */
export const SendBackPayloadSchema = z.strictObject({
  comment: z
    .string()
    .trim()
    .min(1, { error: "must say what to change" })
    .max(4000, { error: "must be at most 4000 characters" }),
});
export type SendBackPayload = z.infer<typeof SendBackPayloadSchema>;

/** Every error response: what went wrong and how to fix it (§2.8). */
export const ErrorBodySchema = z.strictObject({
  code: z.enum(HQ_ERROR_CODES),
  message: z.string(),
  fix: z.string().optional(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export interface MachineUsage {
  runningAgents: number;
  maxAgents: number;
}

export interface AccountUsage {
  accountId: string;
  runningAgents: number;
  /** The account's own limit; absent while none is set (ADR 0045). */
  maxAgents?: number;
}

/**
 * An event as clients receive it (ADR 0045): the agent token hash of `agent.hired` / `agent.state` stays
 * inside the daemon.
 */
export type ClientEvent =
  | Exclude<StoredEvent, { type: "agent.hired" | "agent.state" }>
  | Omit<Extract<StoredEvent, { type: "agent.hired" }>, "tokenHash">
  | Omit<Extract<StoredEvent, { type: "agent.state" }>, "tokenHash">;

/** Server → client. `events` are batched about every 50 ms. */
export type WsServerMessage =
  | { t: "events"; from: number; events: ClientEvent[] }
  /** `history`: the mirror's whole screen and scrollback, sent first; the client clears before it. */
  | { t: "term"; agentId: string; data: string; history?: true }
  | { t: "limits"; machine: MachineUsage; accounts: AccountUsage[] };

/** Client → server; validated on receipt. */
export const WsClientMessageSchema = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("sub-term"), agentId: AgentIdSchema }),
  z.strictObject({ t: z.literal("unsub-term"), agentId: AgentIdSchema }),
  z.strictObject({ t: z.literal("resume-from"), eventId: z.number().int().nonnegative() }),
]);
export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;

/** `GET /api/projects/:id/snapshot` (§2.3): every projection once, then deltas over the WebSocket. */
export interface ProjectSnapshot {
  project: ProjectSummary;
  /** Send this as `resume-from` on the WebSocket to receive everything after the snapshot. */
  lastEventId: number;
  tasks: Record<string, TaskRow>;
  agents: Record<string, AgentView>;
  pullRequests: Record<string, PullRequestRow>;
  /** Inbox items (open and resolved). */
  actions: Record<string, ActionRow>;
  /** Undelivered messages (§1.6 queue); delivered ones are history in the `messages` table. */
  messages: Record<string, MessageRow>;
  /** `request_access` calls and their decisions (ADR 0007). */
  accessRequests: Record<string, AccessRequestRow>;
  /** Grants, active and revoked (§1.7; the audit view reads revoked ones too). */
  grants: Record<string, GrantRow>;
  /** The newest blocked requests (ADR 0057). */
  networkBlocked: NetworkBlockedState;
  /** Detected stack domains the user allowed or denied (OQ-20, ADR 0065). */
  stackDomains: StackDomainsState;
  /**
   * Where the project's agents run (ADR 0012): `survivesRestart: false` (node-pty on Windows) means
   * agents stop with the daemon, and the UI says so (§1.6). null: no agents are run for it.
   */
  sessions: { kind: SessionHostKind; survivesRestart: boolean } | null;
  /** Each agent's effective allowlist with the layer of every entry (§1.7 Settings → Network). */
  allowlists: Record<string, AllowlistView>;
  /** Why `.kdsah-hq/network.yaml` was refused; agents get the strict preset until it is fixed. */
  networkConfigError: string | null;
  // Every other projection the UI reads (ADR 0045), so the browser's engine starts complete.
  milestones: MilestonesState;
  milestoneReviews: MilestoneReviewsState;
  /** The input and spec (ADR 0039); null before any input. */
  spec: SpecRow | null;
  teamProposals: TeamProposalsState;
  /** The team as last approved (ADR 0037); null before the first approval. */
  approvedTeam: ApprovedTeamRow | null;
  draftMilestones: DraftMilestonesState;
  draftTasks: DraftTasksState;
  planChanges: PlanChangesState;
  priorities: PrioritiesState;
  gateRuns: GateRunsState;
  costs: CostsState;
  signins: SigninsState;
  watchdog: WatchdogState;
  /** The project's settings (ADR 0043); null while its project.json cannot be read. */
  settings: SettingsRow | null;
  /** Whether the project runs, and why it is paused (ADR 0049); null: active since it was created. */
  projectStatus: ProjectStatusRow | null;
}

/** `GET /api/projects/:id/events` (ADR 0045): older events, newest first, token hashes removed. */
export interface EventsPage {
  events: ClientEvent[];
  /** Pass as `before` for the next (older) page; null when there is none. */
  nextBefore: number | null;
}

/** A message as the history table keeps it (ADR 0008): every message, delivered or not. */
export type MessageHistoryRow = Pick<
  MessageRow,
  "id" | "threadId" | "fromId" | "toId" | "kind" | "body" | "at" | "deliveredAt"
>;

/** `GET /api/projects/:id/messages` (ADR 0045): the message history, newest first. */
export interface MessagesPage {
  messages: MessageHistoryRow[];
  /** Pass as `before` for the next (older) page; null when there is none. */
  nextBefore: number | null;
}

/** Query of `GET /api/projects/:id/events`. */
export const EventsQuerySchema = z.strictObject({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/** Query of `GET /api/projects/:id/messages`. */
export const MessagesQuerySchema = z.strictObject({
  agent: z.string().min(1).max(40).optional(),
  thread: z.string().min(1).max(100).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/** One agent's effective allowlist (§1.7); `open`: the project uses the open preset. */
export interface AllowlistView {
  open: boolean;
  entries: {
    domain: string;
    layer: "base" | "stack" | "role" | "project" | "grant";
    expiresAt?: string;
    exfilRisk: boolean;
  }[];
}

/** One prerequisite check (§1.17 wizard step 2). `fix` is the install command for this OS. */
export interface SetupCheck {
  id: "node" | "git" | "gh-or-glab" | "tmux" | "sbx" | "keychain";
  label: string;
  status: "ok" | "missing" | "outdated" | "skipped";
  required: boolean;
  version?: string;
  /** One plain sentence saying what the tool is for. */
  explain: string;
  fix?: string;
}

/** `GET /api/setup/checks` and `npx kdsah-hq doctor`. */
export interface SetupReport {
  machine: {
    os: "macos" | "windows" | "linux";
    release: string;
    ramGb: number;
    cpus: number;
    /** §1.17 step 1: suggested maximum concurrent agents, user-adjustable. */
    suggestedMaxAgents: number;
  };
  checks: SetupCheck[];
  /** True when every required check passed. */
  ok: boolean;
}

/** `GET /api/projects` item (§2.3): one row of `global.db` `projects`. Clients validate it with zod. */
export const ProjectSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  repoRoot: z.string(),
  remoteUrl: z.string().optional(),
  provider: z.enum(["github", "gitlab"]).optional(),
  status: z.string(),
  priority: z.number(),
  createdAt: z.string(),
});

export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

/** One project's line in the Lobby (§1.4, ADR 0045), computed from its projections. */
export const LobbySummarySchema = z.object({
  agentsWorking: z.number().int().nonnegative(),
  agentsTotal: z.number().int().nonnegative(),
  /** Open Inbox items. */
  needsYou: z.number().int().nonnegative(),
  /** API-billed spend today (UTC day), in US dollars. */
  costTodayUsd: z.number().nonnegative(),
  milestones: z.object({
    completed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
});
export type LobbySummary = z.infer<typeof LobbySummarySchema>;

/** `GET /api/projects` item: the project and its Lobby line (older clients ignore `lobby`). */
export const ProjectListItemSchema = ProjectSummarySchema.extend({
  /** Absent when the project's figures could not be read (its database failed to open). */
  lobby: LobbySummarySchema.optional(),
});
export type ProjectListItem = z.infer<typeof ProjectListItemSchema>;

/** `GET /api/limits` (ADR 0045) and the WebSocket `limits` message: agents running on this machine. */
export interface LimitsView {
  machine: MachineUsage;
  accounts: AccountUsage[];
}

/** `POST /api/projects` success body: the project, and whether this call created it. */
export const RegisterProjectResultSchema = z.object({
  project: ProjectSummarySchema,
  created: z.boolean(),
});
export type RegisterProjectResult = z.infer<typeof RegisterProjectResultSchema>;

/**
 * A passkey confirmation (ADR 0011): the challenge HQ issued for one decision, answered by the user's
 * authenticator. The WebAuthn fields are checked by the WebAuthn verifier; only their shape here.
 */
export const ApprovalProofSchema = z.strictObject({
  challengeId: z.string().min(1).max(100),
  response: z.object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal("public-key"),
    clientExtensionResults: z.record(z.string(), z.unknown()),
    authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
    response: z.object({
      clientDataJSON: z.string().min(1).max(4096),
      authenticatorData: z.string().min(1).max(4096),
      // Post-quantum passkeys (ML-DSA, which browsers and authenticators now offer) sign with up to
      // 4627 bytes: about 6200 characters in base64url.
      signature: z.string().min(1).max(8192),
      userHandle: z.string().max(1024).optional(),
    }),
  }),
});
export type ApprovalProof = z.infer<typeof ApprovalProofSchema>;

/** `PUT /api/projects/:id/settings` (ADR 0043). */
export const PutSettingsBodySchema = z.strictObject({
  settings: ProjectSettingsSchema,
  /** The committed files' settings hash the user accepted (shown by `GET` as `file.hash`). */
  acceptFileHash: Sha256Schema.optional(),
  /** A passkey approval bound to this change; needed when it widens what HQ may do or spend. */
  approval: ApprovalProofSchema.optional(),
});
export type PutSettingsBody = z.infer<typeof PutSettingsBodySchema>;

/** `GET /api/projects/:id/network` (ADR 0057): every agent's allowlist right now. */
export interface NetworkView {
  allowlists: Record<string, AllowlistView>;
  /** Why `.kdsah-hq/network.yaml` was refused; agents get the strict preset until it is fixed. */
  configError: string | null;
}

/** `POST /api/projects/:id/access-requests` (ADR 0057): a domain asked for on an agent's behalf. */
export const RequestOnBehalfBodySchema = z.strictObject({
  agentId: AgentIdSchema,
  kind: z.literal("domain"),
  value: z.string().min(1).max(253),
});
export type RequestOnBehalfBody = z.infer<typeof RequestOnBehalfBodySchema>;

/** `GET /api/settings`: this machine's choices (ADR 0056). */
export interface MachineSettingsView {
  /** Where hired agents run; null until chosen (no one is hired until then, OQ-24). */
  sandboxMode: SandboxMode | null;
  notifications: NotificationSettings;
  /** Why `~/.kdsah-hq/settings.json` could not be read (the values above are then the defaults). */
  error?: string;
}

/** `PUT /api/settings`: change one or both; no passkey (OQ-24: sandbox mode needs none). */
export const PutMachineSettingsBodySchema = z
  .strictObject({
    sandboxMode: SandboxModeSchema.optional(),
    notifications: NotificationSettingsSchema.optional(),
  })
  .refine((b) => b.sandboxMode !== undefined || b.notifications !== undefined, {
    error: "send sandboxMode or notifications",
  });
export type PutMachineSettingsBody = z.infer<typeof PutMachineSettingsBodySchema>;

/**
 * `POST /api/setup/clone` (§1.11, ADR 0064): clone a repository from its address into HQ's home
 * (`projects/<id>/main`). https or SSH addresses (SSH is cloned over https); plain http is refused. The
 * GitHub or GitLab token used is `accountId`, else the newest one for the host (a public repository needs
 * none).
 */
export const SetupCloneBodySchema = z.strictObject({
  url: z.string().trim().min(1).max(2048),
  accountId: OpaqueIdSchema.optional(),
  onRemoteExists: z.enum(["open-existing", "create-new"]).optional(),
});
export type SetupCloneBody = z.infer<typeof SetupCloneBodySchema>;

/** A repository name as GitHub and GitLab accept it (also the new folder's name). */
export const RepoNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,100}$/u, { error: "use letters, digits, dot, dash or underscore" })
  .refine((n) => n !== "." && n !== ".." && !n.endsWith(".git"), { error: "not a usable name" });

/**
 * `POST /api/setup/new` (§1.11, ADR 0064): a new repository in `<parentDir>/<name>` with a README and a
 * first commit; with `remote`, also created on GitHub or GitLab through the account's API and pushed.
 */
export const SetupNewBodySchema = z.strictObject({
  parentDir: AbsolutePathSchema,
  name: RepoNameSchema,
  /**
   * Who the first commit is by, when git has no `user.name` / `user.email` yet (used for that commit
   * only; nothing is written to the user's git config).
   */
  author: z
    .strictObject({
      name: z.string().trim().min(1).max(100),
      email: z.email().max(254),
    })
    .optional(),
  remote: z
    .strictObject({
      accountId: OpaqueIdSchema,
      /** An organisation (GitHub) or group path (GitLab); absent: the token's own account. */
      owner: z.string().trim().min(1).max(255).optional(),
      visibility: z.enum(["private", "public"]),
    })
    .optional(),
});
export type SetupNewBody = z.infer<typeof SetupNewBodySchema>;

/**
 * `POST /api/projects/:id/setup/test-run` (§1.17, OQ-32, ADR 0067): the one line the lead adds to
 * README.md through a pull request. One line of plain text.
 */
export const SetupTestRunBodySchema = z.strictObject({
  line: z
    .string()
    .trim()
    .min(1)
    .max(200)
    // No line or paragraph separator or control character: one line in every viewer.
    .refine((l) => !/[\p{Cc}\u2028\u2029]/u.test(l), { error: "must be a single line of text" }),
});
export type SetupTestRunBody = z.infer<typeof SetupTestRunBodySchema>;

/** The setup test run as the wizard shows it. */
export interface SetupTestRunView {
  taskId: string;
  status: TaskStatus;
  prNumber?: number;
}

/** `POST /api/setup/projects/:id/access`: what the connected token may do in the repository. */
export interface SetupAccessView {
  canPush: boolean;
  canOpenPR: boolean;
  defaultBranch: string;
  protected: boolean;
}

/**
 * `GET /api/setup/state[?project=]` (§1.17, ADR 0064): what is already done, read from real state (no
 * probes). The wizard ticks each step from it; `firstRun` routes the UI to the wizard.
 */
export interface SetupStateView {
  firstRun: boolean;
  finishedAt?: string;
  sandboxMode: SandboxMode | null;
  projects: number;
  /** Connected Claude Code or Codex accounts. */
  aiAccounts: number;
  /** Connected GitHub or GitLab tokens. */
  repoAccounts: number;
  passkey: boolean;
  telegram: { connected: boolean; paired: boolean };
  project?: {
    id: string;
    name: string;
    remoteUrl?: string;
    provider?: "github" | "gitlab";
    /** Documents uploaded for the lead (the PRD step). */
    inputs: number;
    /** Whether HQ runs agents for it (a GitHub or GitLab remote it can reach). */
    runsAgents: boolean;
    /**
     * Whether a GitHub or GitLab token this project may use is connected for its remote's host (the
     * repo step is not done without one, ADR 0070). Always true for a project with no such remote.
     */
    gitToken: boolean;
    /** Why HQ cannot run the project's agents right now (its last recovery error), if it cannot. */
    blocked?: string;
    /** The newest setup test run (OQ-32), if one was started. */
    testRun?: SetupTestRunView;
  };
}

/**
 * `GET /api/projects/:id/stack` (OQ-20, ADR 0065): the stacks detected in the repository and each of
 * their domains — pending until the user decides, then allowed or denied.
 */
export interface StackView {
  stacks: {
    id: string;
    label: string;
    domains: string[];
    /**
     * Where the entry comes from: HQ's shipped registry, or the project's own `.kdsah-hq/registry/`
     * (`file`), which anyone with push access can change — the UI says so.
     */
    source: "shipped" | "project";
    file?: string;
  }[];
  domains: { domain: string; stackId: string; status: "pending" | "allowed" | "denied" }[];
}

/** `POST /api/projects/:id/stack/domains`: allowing any domain needs the passkey (it widens access). */
export const DecideStackDomainsBodySchema = z.strictObject({
  decisions: z.array(StackDomainDecisionSchema).min(1).max(200),
  approval: ApprovalProofSchema.optional(),
});
export type DecideStackDomainsBody = z.infer<typeof DecideStackDomainsBodySchema>;

/** `GET /api/telegram` (ADR 0063): whether a bot is connected and a chat paired. Never the token. */
export interface TelegramStatus {
  connected: boolean;
  paired: boolean;
  /** A pairing code is waiting to be sent to the bot. */
  pairingOpen: boolean;
  botUsername?: string;
}

/** `POST /api/telegram/pairing`: the one-time code to send to the bot within ten minutes. */
export interface TelegramPairingView {
  code: string;
  expiresAt: string;
  botUsername?: string;
}

/** `GET /api/projects/:id/settings`. */
export interface SettingsView {
  /** null while the project has no settings (its `project.json` cannot be read; changes are refused). */
  settings: ProjectSettings | null;
  source: "file" | "user";
  /** The committed files right now: their settings and hash, or why they could not be read. */
  file: { settings: ProjectSettings; hash: string } | { error: string };
  /** True when the committed files describe other settings than the ones the user last accepted. */
  fileDiffers: boolean;
}
