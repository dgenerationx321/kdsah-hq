import { describe, expect, it } from "vitest";
import type { AgentRow, AgentsState } from "@kdsah-hq/shared";
import { rateLimitPauses, rateLimitResumes } from "./ratelimit.js";

/** P2-14: rate-limit pause and resume (§1.12, ADR 0033), pure. */

const NOW = Date.parse("2026-12-03T10:00:00Z");
const agent = (id: string, over: Partial<AgentRow> = {}): AgentRow =>
  ({ id, role: "backend-dev", status: "working", ...over }) as unknown as AgentRow;
const team = (...agents: AgentRow[]): AgentsState =>
  Object.fromEntries(agents.map((a) => [a.id, a]));

describe("rate-limit pauses", () => {
  it("pause the agent and its account's other agents until the reset", () => {
    const agents = team(
      agent("ravi", { accountId: "acct_1" }),
      agent("meera", { accountId: "acct_1", status: "idle" }),
      agent("quinn", { accountId: "acct_2" }),
      agent("old", { accountId: "acct_1", status: "stopped" }),
    );
    const resetAt = "2026-12-03T13:00:00.000Z";
    expect(rateLimitPauses({ agents, agentId: "ravi", resetAt, now: NOW })).toEqual([
      { agentId: "ravi", accountId: "acct_1", resetAt },
      { agentId: "meera", accountId: "acct_1", resetAt },
    ]);
  });

  it("wait the default without a usable reset time; skip agents already paused for a limit", () => {
    const agents = team(agent("ravi"), agent("x", { status: "paused", reason: "rate_limit" }));
    expect(rateLimitPauses({ agents, agentId: "ravi", now: NOW })[0]?.resetAt).toBe(
      "2026-12-03T10:15:00.000Z",
    );
    expect(
      rateLimitPauses({ agents, agentId: "ravi", resetAt: "2026-12-03T09:00:00Z", now: NOW })[0]
        ?.resetAt,
    ).toBe("2026-12-03T10:15:00.000Z");
    expect(rateLimitPauses({ agents, agentId: "x", now: NOW })).toEqual([]);
    expect(rateLimitPauses({ agents, agentId: "nobody", now: NOW })).toEqual([]);
  });
});

describe("rate-limit pauses leave other states alone", () => {
  it("pause account mates only while idle or working", () => {
    const agents = team(
      agent("ravi", { accountId: "acct_1" }),
      agent("asks", { accountId: "acct_1", status: "needs_input" }),
      agent("stuck", { accountId: "acct_1", status: "stuck" }),
      agent("off", { accountId: "acct_1", status: "offline" }),
      agent("idle", { accountId: "acct_1", status: "idle" }),
    );
    expect(rateLimitPauses({ agents, agentId: "ravi", now: NOW }).map((p) => p.agentId)).toEqual([
      "ravi",
      "idle",
    ]);
  });
});

describe("rate-limit resumes", () => {
  it("are the agents whose reset time has passed", () => {
    const agents = team(
      agent("due", { status: "paused", reason: "rate_limit", resetAt: "2026-12-03T09:59:00Z" }),
      agent("later", { status: "paused", reason: "rate_limit", resetAt: "2026-12-03T11:00:00Z" }),
      agent("budget", { status: "paused", reason: "budget" }),
    );
    expect(rateLimitResumes(agents, NOW)).toEqual(["due"]);
  });
});
