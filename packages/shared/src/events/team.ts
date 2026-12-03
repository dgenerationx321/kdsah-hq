import { z } from "zod";
import { AgentIdSchema, OpaqueIdSchema, Sha256Schema, TimestampSchema } from "../ids.js";
import { ProposedAgentSchema, proposeTeam } from "../mcp.js";
import {
  AgentCliSchema,
  AgentStateReasonSchema,
  AgentStatusSchema,
  ModelTierSchema,
  RoleIdSchema,
  SandboxModeSchema,
} from "../states.js";
import { defineEvent } from "./common.js";

/**
 * Team and agent events (§1.5, §1.9). `tokenHash` is the SHA-256 of the agent token, never the
 * token: the agents projection must be rebuildable from events, and tokens rotate on restart (D2).
 */

export const TeamProposed = defineEvent("team.proposed", {
  proposalId: OpaqueIdSchema,
  actionId: OpaqueIdSchema,
  proposal: proposeTeam,
});

export const TeamApproved = defineEvent("team.approved", {
  proposalId: OpaqueIdSchema,
  actionId: OpaqueIdSchema,
  /** The team as approved; `names` when the user named the agents (ADR 0035). */
  agents: z
    .array(
      ProposedAgentSchema.extend({ names: z.array(z.string().min(1).max(40)).max(4).optional() }),
    )
    .min(1),
  edited: z.boolean(),
});

export const AgentHired = defineEvent("agent.hired", {
  agentId: AgentIdSchema,
  name: z.string().min(1).max(40),
  role: RoleIdSchema,
  cli: AgentCliSchema,
  modelTier: ModelTierSchema.optional(),
  sandboxMode: SandboxModeSchema,
  accountId: OpaqueIdSchema.optional(),
  tokenHash: Sha256Schema,
});

export const AgentState = defineEvent("agent.state", {
  agentId: AgentIdSchema,
  status: AgentStatusSchema,
  reason: AgentStateReasonSchema.optional(),
  resetAt: TimestampSchema.optional(),
  sessionId: z.string().min(1).max(200).optional(),
  tokenHash: Sha256Schema.optional(),
  restarted: z.literal(true).optional(),
});

export const teamEvents = [TeamProposed, TeamApproved, AgentHired, AgentState] as const;
