import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActionRow, ProjectSnapshot, SettingsView } from "@kdsah-hq/shared";
import { createAgentWorld } from "../testing/agent-world.js";
import { putSettings } from "../testing/approvals-kit.js";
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
    expect(Object.values(s.w.runtime.engine.state("accessRequests"))[0]?.status).toBe("denied");
    expect(await s.fetchDecision("https://docs.stripe.com/api")).toBe("deny");
  });

  it("reads network.yaml's own lists live; preset and project list come from the settings (ADR 0043); a damaged file fails closed", async () => {
    const s = await setup();
    const repo = s.w.daemon.registry.get(s.w.project.id).repoRoot;
    const id = s.w.project.id;
    mkdirSync(join(repo, ".kdsah-hq"), { recursive: true });
    writeFileSync(
      join(repo, ".kdsah-hq", "network.yaml"),
      "preset: balanced\nproject: [docs.mycompany.com]\nagents:\n  meera: [api.razorpay.com]\n",
    );
    // Per-agent lists follow the file; the project list was seeded at registration (no file then).
    expect(await s.fetchDecision("https://api.razorpay.com/v1")).toBe("allow");
    expect(await s.fetchDecision("https://docs.mycompany.com/x")).toBe("deny");
    const settings = (await (
      await h.api(s.w.daemon, `/api/projects/${id}/settings`)
    ).json()) as SettingsView;
    expect(settings.fileDiffers).toBe(true);
    expect("hash" in settings.file && settings.file.settings.network.project).toEqual([
      "docs.mycompany.com",
    ]);
    // The user takes the files' values: a new website widens access, so the passkey confirms it.
    const fileHash = "hash" in settings.file ? settings.file.hash : "";
    const fileSettings = "hash" in settings.file ? settings.file.settings : undefined;
    expect((await putSettings(h, s.w.daemon, id, fileSettings, undefined, fileHash)).status).toBe(
      403,
    );
    expect((await putSettings(h, s.w.daemon, id, fileSettings, s.w.passkey, fileHash)).status).toBe(
      200,
    );
    expect(await s.fetchDecision("https://docs.mycompany.com/x")).toBe("allow");
    const snapshot = (await (
      await h.api(s.w.daemon, `/api/projects/${id}/snapshot`)
    ).json()) as ProjectSnapshot;
    expect(snapshot.allowlists.meera?.entries).toContainEqual({
      domain: "api.razorpay.com",
      layer: "project",
      exfilRisk: false,
    });
    // A damaged file: back to the narrowest list, never wider.
    writeFileSync(join(repo, ".kdsah-hq", "network.yaml"), "preset: [nope\n");
    expect(await s.fetchDecision("https://docs.mycompany.com/x")).toBe("deny");
    expect(await s.fetchDecision("https://api.razorpay.com/v1")).toBe("deny");
    const damaged = (await (
      await h.api(s.w.daemon, `/api/projects/${id}/snapshot`)
    ).json()) as ProjectSnapshot;
    expect(damaged.networkConfigError).toMatch(/network\.yaml/u);
    // A same-size edit is still picked up (the cache is by content, not by modification time).
    writeFileSync(
      join(repo, ".kdsah-hq", "network.yaml"),
      "agents:\n  meera: [api.razorpay.com]\n",
    );
    expect(await s.fetchDecision("https://api.razorpay.com/v1")).toBe("allow");
    writeFileSync(
      join(repo, ".kdsah-hq", "network.yaml"),
      "agents:\n  meera: [api.razorpay.org]\n",
    );
    expect(await s.fetchDecision("https://api.razorpay.com/v1")).toBe("deny");
    // Editing the file's preset changes nothing by itself; the user opens it in Settings.
    writeFileSync(join(repo, ".kdsah-hq", "network.yaml"), "preset: open\n");
    expect(await s.fetchDecision("https://anything.example.org/")).toBe("deny");
    const current = s.w.daemon.registry.settings(id);
    expect(
      (
        await putSettings(
          h,
          s.w.daemon,
          id,
          { ...current, network: { preset: "open", project: [] } },
          s.w.passkey,
        )
      ).status,
    ).toBe(200);
    expect(await s.fetchDecision("https://anything.example.org/")).toBe("allow");
    // Even open never reaches cloud metadata.
    expect(await s.fetchDecision("http://169.254.169.254/latest/meta-data/")).toBe("deny");
  });

  it("grants for the agent or the whole project, and refuses a second decision", async () => {
    const s = await setup();
    const first = await s.askFor("docs.stripe.com");
    const agentGrant = await s.w.resolve(first, {
      decision: "approve",
      payload: { scope: "agent" },
    });
    expect(agentGrant.status).toBe(200);
    expect((await s.w.resolve(first, { decision: "deny" })).status).toBe(409);
    const second = await s.askFor("api.github.com");
    const projectGrant = await s.w.resolve(second, {
      decision: "approve",
      payload: { scope: "project" },
    });
    expect(projectGrant.status).toBe(200);
    const grants = Object.values(s.w.runtime.engine.state("grants"));
    expect(grants.find((g) => g.value === "docs.stripe.com")).toMatchObject({
      scope: "agent",
      agentId: "meera",
    });
    const projectWide = grants.find((g) => g.value === "api.github.com");
    expect(projectWide?.scope).toBe("project");
    expect(projectWide?.agentId).toBeUndefined();
    s.time.advance(2 * 60 * 60 * 1000); // lasting grants do not expire
    expect(await s.fetchDecision("https://docs.stripe.com/")).toBe("allow");
  });

  it("refuses to approve a secret request before any passkey is asked for", async () => {
    const s = await setup();
    const client = await s.w.mcp(s.w.tokens.meera);
    await client.callTool({
      name: "request_access",
      arguments: { kind: "secret", value: "STRIPE_KEY", reason: "The task calls Stripe in tests" },
    });
    const item = Object.values(s.w.runtime.engine.state("actions")).find(
      (a: ActionRow) => a.kind === "access" && a.status === "open",
    );
    // No passkey confirmation at all: refused for the kind (409), not for the missing passkey (403).
    const res = await h.api(
      s.w.daemon,
      `/api/projects/${s.w.project.id}/actions/${item?.id ?? ""}`,
      { body: { decision: "approve", payload: { scope: "hour" } } },
    );
    expect(res.status).toBe(409);
  });

  it("keeps agents out of the project's HQ config (.kdsah-hq/)", async () => {
    const s = await setup();
    const ws = s.w.workspaceOf("meera");
    const res = await s.w.hook("meera", "PreToolUse", s.w.tokens.meera, {
      tool_name: "Write",
      cwd: ws,
      tool_input: { file_path: join(ws, ".kdsah-hq", "network.yaml"), content: "preset: open" },
    });
    expect(await res.json()).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });
});
