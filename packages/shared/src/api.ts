import { z } from "zod";
import { HQ_ERROR_CODES } from "./errors.js";
import { AgentIdSchema, ProjectIdSchema, Sha256Schema } from "./ids.js";
import { ProjectSettingsSchema, type ProjectSettings } from "./config/project-settings.js";
import { JsonValueSchema, type StoredEvent } from "./events/index.js";
import type {
  AccessRequestRow,
  ActionRow,
  AgentView,
  GrantRow,
  MessageRow,
  PullRequestRow,
  TaskRow,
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

/** `POST /api/projects/:id/prd` (§2.3, P2-06): the documents the lead works from. */
export const PrdUploadBodySchema = z.strictObject({
  documents: z
    .array(
      z.strictObject({
        name: z
          .string()
          .trim()
          .min(1, { error: "must not be empty" })
          .max(120, { error: "must be at most 120 characters" }),
        /** `pdf`: the file as base64; `markdown` and `paste`: the text. */
        kind: z.enum(["markdown", "paste", "pdf"]),
        content: z
          .string()
          .min(1, { error: "must not be empty" })
          .max(14_000_000, { error: "must be at most about 10 MB" }),
      }),
    )
    .min(1, { error: "must have at least one document" })
    .max(10, { error: "must have at most 10 documents" }),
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
  maxAgents: number;
}

/** Server → client. `events` are batched about every 50 ms. */
export type WsServerMessage =
  | { t: "events"; from: number; events: StoredEvent[] }
  | { t: "term"; agentId: string; data: string }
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
  /**
   * Where the project's agents run (ADR 0012): `survivesRestart: false` (node-pty on Windows) means
   * agents stop with the daemon, and the UI says so (§1.6). null: no agents are run for it.
   */
  sessions: { kind: SessionHostKind; survivesRestart: boolean } | null;
  /** Each agent's effective allowlist with the layer of every entry (§1.7 Settings → Network). */
  allowlists: Record<string, AllowlistView>;
  /** Why `.kdsah-hq/network.yaml` was refused; agents get the strict preset until it is fixed. */
  networkConfigError: string | null;
}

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
      signature: z.string().min(1).max(1024),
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
