import { z } from "zod";

/** Task states (§2.1). Blocked and Cancelled can be reached from any active state. */
export const TaskStatusSchema = z.enum([
  "todo",
  "assigned",
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "done",
  "reverted",
  "blocked",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/** Agent states (§2.1). */
export const AgentStatusSchema = z.enum([
  "provisioning",
  "signing_in",
  "idle",
  "working",
  "needs_input",
  "paused",
  "stuck",
  "offline",
  "stopped",
]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

/** Why an agent changed state; stored with `agent.state` (§2.1 "reason stored"). */
export const AgentStateReasonSchema = z.enum([
  "rate_limit",
  "budget",
  "user",
  "project",
  "auth",
  "permission_prompt",
  "ask_user",
  /** Waiting on the lead's answer to its question (ADR 0087). */
  "ask_lead",
  "watchdog",
  "session_lost",
  /** Retired from the team by an approved team change (ADR 0037). */
  "retired",
]);
export type AgentStateReason = z.infer<typeof AgentStateReasonSchema>;

/** The seven v1 roles (§1.10). */
export const RoleIdSchema = z.enum([
  "lead",
  "pm",
  "frontend-dev",
  "backend-dev",
  "qa",
  "security-engineer",
  "reviewer",
]);
export type RoleId = z.infer<typeof RoleIdSchema>;

/** `checks` is HQ's own lint/typecheck/test/build run (§1.12), recorded like a gate (P0-02 D1). */
export const GateKindSchema = z.enum(["checks", "qa", "security", "review"]);
export type GateKind = z.infer<typeof GateKindSchema>;

/** The gate each v1 gate role reviews for (§1.10, ADR 0030). */
export const GATE_OF_ROLE: Readonly<Record<string, Exclude<GateKind, "checks">>> = {
  qa: "qa",
  "security-engineer": "security",
  reviewer: "review",
};

export const PrStateSchema = z.enum(["open", "merged", "closed"]);
export type PrState = z.infer<typeof PrStateSchema>;

/** Task size; stored as 1/2/3 in `tasks.size` (§1.5). */
export const SizeSchema = z.enum(["S", "M", "L"]);
export type Size = z.infer<typeof SizeSchema>;
export const SIZE_WEIGHT: Readonly<Record<Size, number>> = { S: 1, M: 2, L: 3 };

/** AgentAdapter ids (§1.6). The team proposal's `cli: claude` maps to `claude-code` at hire time. */
export const AgentCliSchema = z.enum(["claude-code", "codex"]);
export type AgentCli = z.infer<typeof AgentCliSchema>;

export const ModelTierSchema = z.enum(["small", "medium", "large"]);
export type ModelTier = z.infer<typeof ModelTierSchema>;

export const SandboxModeSchema = z.enum(["sbx", "lite"]);
export type SandboxMode = z.infer<typeof SandboxModeSchema>;

export const GitProviderKindSchema = z.enum(["github", "gitlab"]);
export type GitProviderKind = z.infer<typeof GitProviderKindSchema>;

export const MessageKindSchema = z.enum(["question", "handoff", "blocker", "decision", "info"]);
export type MessageKind = z.infer<typeof MessageKindSchema>;
