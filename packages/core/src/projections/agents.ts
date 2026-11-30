import type {
  AgentCli,
  AgentId,
  AgentStateReason,
  AgentStatus,
  ModelTier,
  Projection,
  RoleId,
  SandboxMode,
  StoredEvent,
} from "@kdsah-hq/shared";
import { illegal, without } from "./machines.js";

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

/**
 * Agents (§2.1 states). Moves are permissive (P0-04 D2): agent state mostly comes from hooks, which
 * may arrive late or not at all. Only `stopped` is final, and `paused` must say why.
 */
export const agentsProjection: Projection<AgentsState> = {
  name: "agents",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    switch (e.type) {
      case "agent.hired": {
        if (state[e.agentId] !== undefined) throw illegal(`Agent ${e.agentId} already exists`);
        return {
          ...state,
          [e.agentId]: {
            id: e.agentId,
            name: e.name,
            role: e.role,
            cli: e.cli,
            ...(e.modelTier === undefined ? {} : { modelTier: e.modelTier }),
            sandboxMode: e.sandboxMode,
            ...(e.accountId === undefined ? {} : { accountId: e.accountId }),
            status: "provisioning",
            tokenHash: e.tokenHash,
            createdAt: e.at,
          },
        };
      }
      case "agent.state": {
        const row = state[e.agentId];
        if (row === undefined) throw illegal(`Agent ${e.agentId} does not exist`);
        if (row.status === "stopped") {
          throw illegal(`Agent ${e.agentId} is stopped; it cannot become ${e.status}`);
        }
        if (e.status === "paused" && e.reason === undefined) {
          throw illegal(`Agent ${e.agentId} cannot be paused without a reason`);
        }
        // offline/stopped mean the session is gone, so its id no longer applies.
        const sessionGone = e.status === "offline" || e.status === "stopped";
        const next: AgentRow = {
          ...without(row, "reason", "resetAt", ...(sessionGone ? (["sessionId"] as const) : [])),
          status: e.status,
          ...(e.reason === undefined ? {} : { reason: e.reason }),
          ...(e.resetAt === undefined ? {} : { resetAt: e.resetAt }),
          ...(e.sessionId === undefined ? {} : { sessionId: e.sessionId }),
          ...(e.tokenHash === undefined ? {} : { tokenHash: e.tokenHash }),
          ...(e.status === "stopped" ? { stoppedAt: e.at } : {}),
        };
        return { ...state, [e.agentId]: next };
      }
      default:
        return state;
    }
  },
};
