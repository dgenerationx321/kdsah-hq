import { z } from "zod";
import { HQ_ERROR_CODES } from "./errors.js";
import { AgentIdSchema, ProjectIdSchema } from "./ids.js";
import { JsonValueSchema, type StoredEvent } from "./events/index.js";
import type { AgentView, PullRequestRow, TaskRow } from "./projections.js";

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

/** `POST /api/projects/:id/actions/:actionId` — resolve an Inbox item. */
export const ResolveActionBodySchema = z.strictObject({
  decision: z.enum(["approve", "edit", "deny", "answer"]),
  payload: JsonValueSchema.optional(),
});
export type ResolveActionBody = z.infer<typeof ResolveActionBodySchema>;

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

/** `GET /api/projects` item (§2.3): one row of `global.db` `projects`. */
export interface ProjectSummary {
  id: string;
  name: string;
  repoRoot: string;
  remoteUrl?: string;
  provider?: "github" | "gitlab";
  status: string;
  priority: number;
  createdAt: string;
}

/** `POST /api/projects` success body: the project, and whether this call created it. */
export interface RegisterProjectResult {
  project: ProjectSummary;
  created: boolean;
}

/** `GET /api/projects/:id/snapshot` (§2.3): every projection once, then deltas over the WebSocket. */
export interface ProjectSnapshot {
  project: ProjectSummary;
  /** Send this as `resume-from` on the WebSocket to receive everything after the snapshot. */
  lastEventId: number;
  tasks: Record<string, TaskRow>;
  agents: Record<string, AgentView>;
  pullRequests: Record<string, PullRequestRow>;
}
