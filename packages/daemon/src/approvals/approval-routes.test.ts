import { afterEach, describe, expect, it } from "vitest";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import type { HqError, RegisterProjectResult } from "@kdsah-hq/shared";
import type { AgentWiring } from "../agents/supervisor.js";
import { createAgentWorld, fixtureEvent } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";
import { updateMachineSettings } from "../settings/machine.js";
import { putPasskeyWindow, putSettings } from "../testing/approvals-kit.js";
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
    const w = await createAgentWorld(h, { agents: fakeWiring({ alive: false }).wiring });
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

  it("skips the passkey only after the user chose a window with the passkey (ADR 0082)", async () => {
    const w = await createAgentWorld(h, { agents: fakeWiring({ alive: false }).wiring });
    const actionId = openMerge(w);
    const url = `/api/projects/${w.project.id}/actions/${actionId}`;
    // The local token alone (what a Lite agent can read) cannot switch the passkey off.
    expect((await putPasskeyWindow(h, w.daemon, "never")).status).toBe(403);
    expect((await h.api(w.daemon, url, { body: { decision: "approve" } })).status).toBe(403);
    // The user's passkey can.
    const set = await putPasskeyWindow(h, w.daemon, "never", w.passkey);
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ window: "never" });
    const asked = await h.api(w.daemon, "/api/approvals/options", {
      body: { projectId: w.project.id, actionId, decision: "approve" },
    });
    expect(await asked.json()).toEqual({ skip: true });
    // The merge is let through (it fails later only because no provider is wired), and audited.
    expect((await h.api(w.daemon, url, { body: { decision: "approve" } })).status).not.toBe(403);
    const audit = [...w.runtime.store.since(0)].flatMap((e) =>
      e.type === "approval.confirmed" ? [e.passkeyId] : [],
    );
    expect(audit).toContain("policy:never");
    // Changing it back still needs the passkey.
    expect((await putPasskeyWindow(h, w.daemon, "always")).status).toBe(403);
  });

  it("ignores a settings file edited while HQ runs: the setting is pinned (ADR 0082)", async () => {
    const w = await createAgentWorld(h, { agents: fakeWiring({ alive: false }).wiring });
    const actionId = openMerge(w);
    // What a Lite agent can do: write "never" into ~/.kdsah-hq/settings.json behind HQ's back.
    updateMachineSettings(w.home, { approvals: { passkeyWindow: "never" } });
    const asked = await h.api(w.daemon, "/api/approvals/options", {
      body: { projectId: w.project.id, actionId, decision: "approve" },
    });
    expect(await asked.json()).toHaveProperty("challengeId");
    const url = `/api/projects/${w.project.id}/actions/${actionId}`;
    expect((await h.api(w.daemon, url, { body: { decision: "approve" } })).status).toBe(403);
    expect(await (await h.api(w.daemon, "/api/approvals/policy")).json()).toEqual({
      window: "always",
    });
  });

  it("lets a widening settings change through under never, and audits it (ADR 0082)", async () => {
    const w = await createAgentWorld(h, { agents: fakeWiring({ alive: false }).wiring });
    expect((await putPasskeyWindow(h, w.daemon, "never", w.passkey)).status).toBe(200);
    const view = (await (
      await h.api(w.daemon, `/api/projects/${w.project.id}/settings`)
    ).json()) as {
      settings: { mode: string };
    };
    const wider = { ...view.settings, mode: "autopilot" };
    expect((await putSettings(h, w.daemon, w.project.id, wider)).status).toBe(200);
    const audit = [...w.runtime.store.since(0)].flatMap((e) =>
      e.type === "approval.confirmed" ? [`${e.scope}:${e.passkeyId}`] : [],
    );
    expect(audit).toContain("settings:policy:never");
  });

  it("lets the first passkey be added only while no agent runs", async () => {
    const daemon = await h.daemon(h.home());
    const auth = createTestAuthenticator({ origin: `http://localhost:${String(daemon.port)}` });
    const { registrationId, options } = (await (
      await h.api(daemon, "/api/passkeys/options", { body: {} })
    ).json()) as { registrationId: string; options: PublicKeyCredentialCreationOptionsJSON };
    const res = await h.api(daemon, "/api/passkeys", {
      body: { registrationId, name: "Laptop", response: auth.register(options) },
    });
    expect(res.status).toBe(201);
    expect(await (await h.api(daemon, "/api/passkeys")).json()).toEqual([
      expect.objectContaining({ name: "Laptop" }),
    ]);
  });

  it("refuses the first passkey while a session host reports a live agent", async () => {
    const wiring = fakeWiring({ alive: true });
    const daemon = await h.daemon(h.home(), { agents: wiring.wiring });
    const { project } = (await (
      await h.api(daemon, "/api/projects", { body: { path: await h.repo("app") } })
    ).json()) as RegisterProjectResult;
    daemon.registry
      .runtime(project.id)
      .store.append(fixtureEvent("agent.hired", { agentId: "meera", name: "meera" }), {
        actor: "hq",
      });
    expect((await h.api(daemon, "/api/passkeys/options", { body: {} })).status).toBe(409);
  });

  it("asks for a challenge only for an open item, and binds what the decision carries", async () => {
    const w = await createAgentWorld(h, { agents: fakeWiring({ alive: false }).wiring });
    const missing = await h.api(w.daemon, "/api/approvals/options", {
      body: { projectId: w.project.id, actionId: "act_nope", decision: "approve" },
    });
    expect(missing.status).toBe(404);
    const actionId = openMerge(w);
    // Confirmed for one payload, sent with another: refused.
    const { challengeId, options } = (await (
      await h.api(w.daemon, "/api/approvals/options", {
        body: { projectId: w.project.id, actionId, decision: "approve", payload: { note: "a" } },
      })
    ).json()) as { challengeId: string; options: PublicKeyCredentialRequestOptionsJSON };
    const res = await h.api(w.daemon, `/api/projects/${w.project.id}/actions/${actionId}`, {
      body: {
        decision: "approve",
        payload: { note: "b" },
        approval: { challengeId, response: w.passkey.assert(options) },
      },
    });
    expect(res.status).toBe(403);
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

  it("reset stops every agent, revokes its token, and lets the user add a passkey again", async () => {
    const fake = fakeWiring({ alive: false });
    const w = await createAgentWorld(h, { agents: fake.wiring });
    const reset = await h.api(w.daemon, "/api/passkeys/reset", { body: {} });
    expect(await reset.json()).toEqual({ reset: true, agentsStopped: true, stopFailed: false });
    expect(fake.killed).toEqual(expect.arrayContaining(["meera", "ravi", "leela"]));
    const agents = w.runtime.engine.state("agents");
    expect(agents.meera?.status).toBe("offline");
    // The old token no longer identifies the agent.
    expect((await w.hook("meera", "Stop", w.tokens.meera)).status).toBe(401);
    // Nothing runs, so the user can add a new first passkey.
    const auth = createTestAuthenticator({ origin: `http://localhost:${String(w.daemon.port)}` });
    const { registrationId, options } = (await (
      await h.api(w.daemon, "/api/passkeys/options", { body: {} })
    ).json()) as { registrationId: string; options: PublicKeyCredentialCreationOptionsJSON };
    const res = await h.api(w.daemon, "/api/passkeys", {
      body: { registrationId, name: "New", response: auth.register(options) },
    });
    expect(res.status).toBe(201);
  });
});

/** A wired project whose session host reports `alive` and records kills; no real sessions. */
const fakeWiring = ({ alive }: { alive: boolean }) => {
  const killed: string[] = [];
  const wiring = {
    pollMs: 600_000,
    forProject: () => ({
      sessionHost: {
        isAlive: () => Promise.resolve(alive),
        kill: (agentId: string) => {
          killed.push(agentId);
          return Promise.resolve();
        },
      },
      provider: { listPullRequests: () => Promise.resolve([]) },
    }),
  } as unknown as AgentWiring;
  return { wiring, killed };
};
