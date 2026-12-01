import { afterEach, describe, expect, it } from "vitest";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import type { HqError, RegisterProjectResult } from "@kdsah-hq/shared";
import type { AgentWiring } from "../agents/supervisor.js";
import { createAgentWorld, fixtureEvent } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";
import { createTestAuthenticator } from "../testing/test-authenticator.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/**
 * OQ-13 / ADR 0011: an agent in Lite mode can read every file HQ writes — the local token in
 * daemon.json included — yet must not be able to approve its own work.
 */
describe("passkey approvals over HTTP", () => {
  const openMerge = (w: Awaited<ReturnType<typeof createAgentWorld>>) => {
    w.runtime.store.append(fixtureEvent("action.created"), { actor: "hq" });
    return "act_merge1";
  };

  it("refuses every way an agent with the local token could approve a merge", async () => {
    const w = await createAgentWorld(h);
    const actionId = openMerge(w);
    const url = `/api/projects/${w.project.id}/actions/${actionId}`;

    // 1. No passkey confirmation at all.
    expect((await h.api(w.daemon, url, { body: { decision: "approve" } })).status).toBe(403);

    // 2. A passkey the agent made itself: registering it needs an existing passkey's approval.
    const forged = createTestAuthenticator({ origin: `http://localhost:${String(w.daemon.port)}` });
    const reg = await h.api(w.daemon, "/api/passkeys/options", { body: {} });
    expect(reg.status).toBe(403);

    // 3. Signing a real challenge with that unregistered key.
    const { challengeId, options } = (await (
      await h.api(w.daemon, "/api/approvals/options", {
        body: { projectId: w.project.id, actionId, decision: "approve" },
      })
    ).json()) as { challengeId: string; options: PublicKeyCredentialRequestOptionsJSON };
    const forgedTry = await h.api(w.daemon, url, {
      body: { decision: "approve", approval: { challengeId, response: forged.assert(options) } },
    });
    expect(forgedTry.status).toBe(403);

    // 4. The agent's own token cannot even ask for a challenge.
    const asAgent = await fetch(`${w.daemon.url}/api/approvals/options`, {
      method: "POST",
      headers: { authorization: `Bearer ${w.tokens.meera}`, "content-type": "application/json" },
      body: JSON.stringify({ projectId: w.project.id, actionId, decision: "approve" }),
    });
    expect(asAgent.status).toBe(401);

    // The user's real passkey does approve it (the merge itself fails later: no provider wired).
    const real = await w.resolve(actionId, { decision: "approve" });
    expect(real.status).not.toBe(403);
  });

  it("lets the first passkey be added only while no agent runs", async () => {
    const daemon = await h.daemon(h.home());
    const auth = createTestAuthenticator({ origin: `http://localhost:${String(daemon.port)}` });
    const options = (await (
      await h.api(daemon, "/api/passkeys/options", { body: {} })
    ).json()) as PublicKeyCredentialCreationOptionsJSON;
    const res = await h.api(daemon, "/api/passkeys", {
      body: { name: "Laptop", response: auth.register(options) },
    });
    expect(res.status).toBe(201);
    expect(await (await h.api(daemon, "/api/passkeys")).json()).toEqual([
      expect.objectContaining({ name: "Laptop" }),
    ]);
  });

  it("starts no agent until a passkey exists", async () => {
    const wiring = {
      pollMs: 600_000,
      forProject: () => ({
        sessionHost: { isAlive: () => Promise.resolve(false) },
        provider: { listPullRequests: () => Promise.resolve([]) },
      }),
    } as unknown as AgentWiring;
    const daemon = await h.daemon(h.home(), { agents: wiring });
    const { project } = (await (
      await h.api(daemon, "/api/projects", { body: { path: await h.repo("app") } })
    ).json()) as RegisterProjectResult;
    const error: unknown = await daemon.supervisor
      ?.startAgent(project.id, "meera")
      .catch((e: unknown) => e);
    expect((error as HqError).code).toBe("APPROVAL_REQUIRED");
  });

  it("resets passkeys only from the local CLI", async () => {
    const w = await createAgentWorld(h);
    const asBrowser = await fetch(`${w.daemon.url}/api/passkeys/reset`, {
      method: "POST",
      headers: { authorization: `Bearer ${w.daemon.browserToken}` },
    });
    expect(asBrowser.status).toBe(403);
    const reset = await h.api(w.daemon, "/api/passkeys/reset", { body: {} });
    expect(reset.status).toBe(200);
    expect(await (await h.api(w.daemon, "/api/passkeys")).json()).toEqual([]);
  });
});
