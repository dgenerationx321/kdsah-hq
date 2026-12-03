import type { AgentRow, AgentsState } from "@kdsah-hq/shared";

/** Without a reset time from the CLI, HQ waits this long before letting the agent try again. */
export const DEFAULT_RATE_LIMIT_WAIT_MS = 15 * 60_000;

export interface RateLimitPause {
  agentId: string;
  accountId?: string;
  resetAt: string;
}

/**
 * Who pauses for a rate limit (§1.12, ADR 0033 §2), pure: the agent that hit it and every other agent of
 * the project on the same account (the limit is the account's), unless already stopped or paused for a
 * limit. Without a reset time the pause lasts the default wait.
 */
export const rateLimitPauses = (input: {
  agents: AgentsState;
  agentId: string;
  resetAt?: string | undefined;
  now: number;
  defaultWaitMs?: number;
}): RateLimitPause[] => {
  const hit = input.agents[input.agentId];
  if (hit === undefined) return [];
  const parsed = input.resetAt === undefined ? Number.NaN : Date.parse(input.resetAt);
  const resetAt = new Date(
    Number.isFinite(parsed) && parsed > input.now
      ? parsed
      : input.now + (input.defaultWaitMs ?? DEFAULT_RATE_LIMIT_WAIT_MS),
  ).toISOString();
  // Account mates only while idle or working: an agent waiting for the user, stuck, signing in or
  // offline keeps its state (a resume would otherwise turn it idle and nudge into its open prompt).
  const affected = (a: AgentRow): boolean =>
    a.id === hit.id ||
    (hit.accountId !== undefined &&
      a.accountId === hit.accountId &&
      (a.status === "idle" || a.status === "working"));
  return Object.values(input.agents)
    .filter(affected)
    .filter((a) => a.status !== "stopped" && !(a.status === "paused" && a.reason === "rate_limit"))
    .map((a) => ({
      agentId: a.id,
      ...(a.accountId === undefined ? {} : { accountId: a.accountId }),
      resetAt,
    }));
};

/** Agents paused for a rate limit whose reset time has passed (ADR 0033 §3), pure. */
export const rateLimitResumes = (agents: AgentsState, now: number): string[] =>
  Object.values(agents)
    .filter(
      (a) =>
        a.status === "paused" &&
        a.reason === "rate_limit" &&
        (a.resetAt === undefined || Date.parse(a.resetAt) <= now),
    )
    .map((a) => a.id);
