import { describe, expect, it } from "vitest";
import type { AgentsState } from "@kdsah-hq/shared";
import { agentsProjection } from "./agents.js";
import { signinQueue, signinsProjection, type SigninsState } from "./signins.js";
import { stored } from "./test-helpers.js";

const hire = (s: AgentsState, agentId: string, accountId: string | undefined, at: string) =>
  agentsProjection.apply(
    s,
    stored("agent.hired", { agentId, name: agentId, accountId, tokenHash: "d".repeat(64) }, at),
  );

describe("sign-in queue (§1.6)", () => {
  const agents = hire(
    hire(
      hire({}, "meera", "acct_sub001", "2026-12-01T10:00:00.000Z"),
      "ravi",
      "acct_key001",
      "2026-12-01T10:01:00.000Z",
    ),
    "tara",
    "acct_sub001",
    "2026-12-01T10:02:00.000Z",
  );
  const kinds = { acct_sub001: "subscription", acct_key001: "api_key" } as const;
  const step = (s: SigninsState, agentId: string, status: string, accountId = "acct_sub001") =>
    signinsProjection.apply(s, stored("account.signin", { agentId, accountId, status }));

  it("lists CLI-login agents in hiring order, never API-key ones", () => {
    expect(signinQueue(agents, {}, kinds).map((i) => [i.agentId, i.status])).toEqual([
      ["meera", "needed"],
      ["tara", "needed"],
    ]);
  });

  it("follows each agent's latest step, and a failed sign-in stays in the queue", () => {
    let s = step({}, "meera", "started");
    s = step(s, "tara", "failed");
    expect(signinQueue(agents, s, kinds).map((i) => i.status)).toEqual(["started", "failed"]);
    s = step(s, "meera", "done");
    expect(signinQueue(agents, s, kinds).map((i) => i.agentId)).toEqual(["tara"]);
  });

  it("does not count a sign-in done for an account the agent no longer uses", () => {
    const s = step({}, "meera", "done", "acct_old0001");
    expect(signinQueue(agents, s, kinds).map((i) => i.agentId)).toEqual(["meera", "tara"]);
  });
});
