import { afterEach, describe, expect, it } from "vitest";
import type { NetworkView, ProjectSnapshot } from "@kdsah-hq/shared";
import { createAgentWorld, fixtureEvent, type AgentWorld } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

/** Settings → Network (§1.7 Visibility, ADR 0057). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const network = async (w: AgentWorld): Promise<NetworkView> =>
  (await (await h.api(w.daemon, `/api/projects/${w.project.id}/network`)).json()) as NetworkView;

const ask = (w: AgentWorld, body: unknown) =>
  h.api(w.daemon, `/api/projects/${w.project.id}/access-requests`, { body });

describe("network view", () => {
  it("reads every agent's allowlist fresh, with a new grant in it", async () => {
    const w = await createAgentWorld(h);
    const before = await network(w);
    expect(Object.keys(before.allowlists).sort()).toEqual(["leela", "meera", "ravi"]);
    expect(before.configError).toBeNull();
    expect(before.allowlists.ravi?.entries.some((e) => e.domain === "data.example.org")).toBe(
      false,
    );
    w.runtime.store.append(
      fixtureEvent("access.granted", {
        grantId: "grant_0001",
        requestId: undefined,
        kind: "domain",
        value: "data.example.org",
        scope: "agent",
        agentId: "ravi",
        expiresAt: undefined,
      }),
      { actor: "user" },
    );
    const after = await network(w);
    expect(after.allowlists.ravi?.entries).toContainEqual(
      expect.objectContaining({ domain: "data.example.org", layer: "grant" }),
    );
  });
});

describe("request on the agent's behalf", () => {
  it("opens an access item in the Inbox, as the user", async () => {
    const w = await createAgentWorld(h);
    const res = await ask(w, { agentId: "ravi", kind: "domain", value: "registry.npmjs.org" });
    expect(res.status).toBe(200);
    const { requestId, actionId } = (await res.json()) as { requestId: string; actionId: string };
    const requests = w.runtime.engine.state("accessRequests");
    expect(requests[requestId]).toMatchObject({
      agentId: "ravi",
      kind: "domain",
      value: "registry.npmjs.org",
      status: "pending",
    });
    expect(w.runtime.engine.state("actions")[actionId]).toMatchObject({ kind: "access" });
    const last = [...w.runtime.store.since(0)].at(-1);
    expect(last?.actor).toBe("user");
    // Asked twice: refused while the first waits.
    const again = await ask(w, { agentId: "ravi", kind: "domain", value: "registry.npmjs.org" });
    expect(again.status).toBe(409);
  });

  it("refuses an address, an unknown agent, other kinds and agent tokens", async () => {
    const w = await createAgentWorld(h);
    expect((await ask(w, { agentId: "ravi", kind: "domain", value: "10.0.0.8" })).status).toBe(400);
    expect(
      (await ask(w, { agentId: "nobody", kind: "domain", value: "data.example.org" })).status,
    ).toBe(404);
    expect((await ask(w, { agentId: "ravi", kind: "secret", value: "NPM_TOKEN" })).status).toBe(
      400,
    );
    const asAgent = await h.api(w.daemon, `/api/projects/${w.project.id}/access-requests`, {
      body: { agentId: "ravi", kind: "domain", value: "data.example.org" },
      token: w.tokens.ravi,
    });
    expect(asAgent.status).toBe(401);
  });

  it("compares hosts as the proxy does, and knows only real agents", async () => {
    const w = await createAgentWorld(h);
    const res = await ask(w, { agentId: "ravi", kind: "domain", value: "Uploads.Example.NET." });
    expect(res.status).toBe(200);
    const { requestId } = (await res.json()) as { requestId: string };
    expect(w.runtime.engine.state("accessRequests")[requestId]?.value).toBe("uploads.example.net");
    // A name every object has is never taken for an agent.
    expect(
      (await ask(w, { agentId: "constructor", kind: "domain", value: "a.example.net" })).status,
    ).not.toBe(200);
  });

  it("the snapshot carries the blocked-requests log", async () => {
    const w = await createAgentWorld(h);
    w.runtime.store.append(
      fixtureEvent("network.blocked", { agentId: "ravi", host: "pastebin.com", via: "proxy" }),
      { actor: "hq" },
    );
    const snap = (await (
      await h.api(w.daemon, `/api/projects/${w.project.id}/snapshot`)
    ).json()) as ProjectSnapshot;
    expect(Object.values(snap.networkBlocked)).toEqual([
      expect.objectContaining({ agentId: "ravi", host: "pastebin.com", via: "proxy" }),
    ]);
  });
});
