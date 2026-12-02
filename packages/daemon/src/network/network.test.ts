import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActionRow, ProjectSnapshot } from "@kdsah-hq/shared";
import { createAgentWorld } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/** A clock the test moves. */
const movableClock = (start: string) => {
  let now = new Date(start);
  return {
    clock: { now: () => now },
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
};

const setup = async () => {
  const time = movableClock("2026-12-02T10:00:00.000Z");
  const w = await createAgentWorld(h, { clock: time.clock, grantSweepMs: 600_000 });
  const workspace = w.workspaceOf("meera");
  mkdirSync(workspace, { recursive: true });
  /** PreToolUse for a web fetch: "allow" or "deny". */
  const fetchDecision = async (url: string): Promise<string> => {
    const res = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "WebFetch",
      cwd: workspace,
      tool_input: { url, prompt: "read it" },
    });
    const body = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string } };
    return body.hookSpecificOutput?.permissionDecision ?? "none";
  };
  const askFor = async (domain: string): Promise<string> => {
    const client = await w.mcp(w.tokens.meera);
    await client.callTool({
      name: "request_access",
      arguments: { kind: "domain", value: domain, reason: "The task needs the Stripe API docs" },
    });
    const item = Object.values(w.runtime.engine.state("actions")).find(
      (a: ActionRow) => a.kind === "access" && a.status === "open",
    );
    if (item === undefined) throw new Error("no access item");
    return item.id;
  };
  return { w, time, fetchDecision, askFor };
};

describe("network access (§1.7)", () => {
  it("allows a requested domain for one hour after the user approves, then revokes it", async () => {
    const s = await setup();
    expect(await s.fetchDecision("https://docs.stripe.com/api")).toBe("deny");
    const actionId = await s.askFor("docs.stripe.com");
    const res = await s.w.resolve(actionId, { decision: "approve", payload: { scope: "hour" } });
    expect(res.status).toBe(200);
    const grant = Object.values(s.w.runtime.engine.state("grants"))[0];
    expect(grant).toMatchObject({
      value: "docs.stripe.com",
      scope: "hour",
      agentId: "meera",
      expiresAt: "2026-12-02T11:00:00.000Z",
    });
    expect(await s.fetchDecision("https://docs.stripe.com/api")).toBe("allow");
    // The agent hears about it.
    const messages = Object.values(s.w.runtime.engine.state("messages"));
    expect(messages.some((m) => m.toId === "meera" && m.body.includes("for one hour"))).toBe(true);
    // An hour later the guard refuses again, and the sweeper revokes the grant.
    s.time.advance(60 * 60 * 1000);
    expect(await s.fetchDecision("https://docs.stripe.com/api")).toBe("deny");
    expect(s.w.daemon.network.sweepExpired()).toBe(1);
    expect(Object.values(s.w.runtime.engine.state("grants"))[0]).toMatchObject({
      status: "revoked",
      revokedReason: "expired",
    });
    expect(s.w.daemon.network.sweepExpired()).toBe(0);
  });

  it("denies, and refuses an approval without a scope before the passkey is used", async () => {
    const s = await setup();
    const actionId = await s.askFor("docs.stripe.com");
    const bad = await s.w.resolve(actionId, { decision: "approve", payload: {} });
    expect(bad.status).toBe(400);
    const denied = await s.w.resolve(actionId, { decision: "deny" });
    expect(denied.status).toBe(200);
    expect(s.w.runtime.engine.state("accessRequests")).toMatchObject({});
    expect(Object.values(s.w.runtime.engine.state("accessRequests"))[0]?.status).toBe("denied");
    expect(await s.fetchDecision("https://docs.stripe.com/api")).toBe("deny");
  });

  it("reads network.yaml (and fails closed to strict when it is damaged)", async () => {
    const s = await setup();
    const repo = s.w.daemon.registry.get(s.w.project.id).repoRoot;
    mkdirSync(join(repo, ".kdsah-hq"), { recursive: true });
    writeFileSync(
      join(repo, ".kdsah-hq", "network.yaml"),
      "preset: balanced\nproject: [docs.mycompany.com]\nagents:\n  meera: [api.razorpay.com]\n",
    );
    expect(await s.fetchDecision("https://docs.mycompany.com/x")).toBe("allow");
    expect(await s.fetchDecision("https://api.razorpay.com/v1")).toBe("allow");
    const snapshot = (await (
      await h.api(s.w.daemon, `/api/projects/${s.w.project.id}/snapshot`)
    ).json()) as ProjectSnapshot;
    expect(snapshot.allowlists.meera?.entries).toContainEqual({
      domain: "api.razorpay.com",
      layer: "project",
      exfilRisk: false,
    });
    // A damaged file: back to the narrowest list, never wider.
    writeFileSync(join(repo, ".kdsah-hq", "network.yaml"), "preset: [nope\n");
    expect(await s.fetchDecision("https://docs.mycompany.com/x")).toBe("deny");
    writeFileSync(join(repo, ".kdsah-hq", "network.yaml"), "preset: open\n");
    expect(await s.fetchDecision("https://anything.example.org/")).toBe("allow");
  });
});
