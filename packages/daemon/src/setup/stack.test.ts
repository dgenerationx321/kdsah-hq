import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { parseEvent, type RegisterProjectResult, type StackView } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { addPasskey, putPasskeyWindow } from "../testing/approvals-kit.js";
import { createHarness } from "../testing/harness.js";

/** Detected stack domains and their confirmation (§1.7, OQ-20, ADR 0065). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const start = async () => {
  const daemon = await h.daemon(h.home());
  const repo = await h.repo("shop");
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ dependencies: { next: "15.0.0", stripe: "17.0.0" } }),
  );
  const reg = await h.api(daemon, "/api/projects", { body: { path: repo } });
  const id = ((await reg.json()) as RegisterProjectResult).project.id;
  const call = async (path: string, body?: unknown) => {
    const res = await h.api(daemon, path, body === undefined ? {} : { body });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const view = async (): Promise<StackView> =>
    (await call(`/api/projects/${id}/stack`)).body as StackView;
  // An agent, so its allowlist can be read.
  daemon.registry
    .runtime(id)
    .store.append(parseEvent(EVENT_FIXTURES["agent.hired"]), { actor: "hq" });
  const agentId = (EVENT_FIXTURES["agent.hired"] as { agentId: string }).agentId;
  const allowlist = () =>
    daemon.network.allowlistFor(id, agentId).entries.map((e) => `${e.layer}:${e.domain}`);
  return { daemon, id, call, view, allowlist };
};

const ALLOW = [{ domain: "nextjs.org", stackId: "nextjs", decision: "allow" }];

describe("stack domains", () => {
  it("are detected and pending: not in any allowlist until decided", async () => {
    const { view, allowlist } = await start();
    const v = await view();
    expect(v.stacks).toContainEqual({
      id: "nextjs",
      label: "Next.js",
      domains: ["nextjs.org"],
      source: "shipped",
    });
    expect(v.domains).toContainEqual({
      domain: "nextjs.org",
      stackId: "nextjs",
      status: "pending",
    });
    expect(v.domains.every((d) => d.status === "pending")).toBe(true);
    expect(allowlist()).not.toContain("stack:nextjs.org");
  });

  it("denying applies at once, without a passkey", async () => {
    const { id, call, view, allowlist } = await start();
    const res = await call(`/api/projects/${id}/stack/domains`, {
      decisions: [{ domain: "nextjs.org", stackId: "nextjs", decision: "deny" }],
    });
    expect(res.status).toBe(200);
    expect((await view()).domains[0]?.status).toBe("denied");
    expect(allowlist()).not.toContain("stack:nextjs.org");
  });

  it("allowing needs the passkey bound to exactly these decisions, then joins the stack layer", async () => {
    const { daemon, id, call, view, allowlist } = await start();
    const auth = await addPasskey(h, daemon);
    expect((await call(`/api/projects/${id}/stack/domains`, { decisions: ALLOW })).status).toBe(
      403,
    );
    const asked = await call("/api/approvals/options", {
      projectId: id,
      purpose: "stack-domains",
      decisions: ALLOW,
    });
    expect(asked.status).toBe(200);
    const { challengeId, options } = asked.body as {
      challengeId: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    };
    const ok = await call(`/api/projects/${id}/stack/domains`, {
      decisions: ALLOW,
      approval: { challengeId, response: auth.assert(options) },
    });
    expect(ok.status).toBe(200);
    expect((await view()).domains[0]?.status).toBe("allowed");
    expect(allowlist()).toContain("stack:nextjs.org");
    const types = [...daemon.registry.runtime(id).store.since(0)].map((e) =>
      e.type === "approval.confirmed" ? `${e.type}:${e.scope}` : e.type,
    );
    expect(types).toContain("approval.confirmed:stack");
  });

  it("inside the user's passkey window, allowing needs no new confirmation (ADR 0082)", async () => {
    const { daemon, id, call, view } = await start();
    const auth = await addPasskey(h, daemon);
    expect((await putPasskeyWindow(h, daemon, "15m", auth)).status).toBe(200);
    // Nothing confirmed yet since the change: still asked.
    expect((await call(`/api/projects/${id}/stack/domains`, { decisions: ALLOW })).status).toBe(
      403,
    );
    const asked = await call("/api/approvals/options", {
      projectId: id,
      purpose: "stack-domains",
      decisions: ALLOW,
    });
    const { challengeId, options } = asked.body as {
      challengeId: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    };
    expect(
      (
        await call(`/api/projects/${id}/stack/domains`, {
          decisions: ALLOW,
          approval: { challengeId, response: auth.assert(options) },
        })
      ).status,
    ).toBe(200);
    // The window is open now: the next allow is let through without one.
    const next = [{ domain: "api.stripe.com", stackId: "stripe", decision: "allow" }];
    const skip = await call("/api/approvals/options", {
      projectId: id,
      purpose: "stack-domains",
      decisions: next,
    });
    expect(skip.body).toEqual({ skip: true });
    expect((await call(`/api/projects/${id}/stack/domains`, { decisions: next })).status).toBe(200);
    const allowed = (await view()).domains
      .filter((d) => d.status === "allowed")
      .map((d) => d.domain);
    expect(allowed).toEqual(expect.arrayContaining(["nextjs.org", "api.stripe.com"]));
  });

  it("a proof for other detected decisions is refused, and nothing is recorded", async () => {
    const { daemon, id, call } = await start();
    const auth = await addPasskey(h, daemon);
    const asked = await call("/api/approvals/options", {
      projectId: id,
      purpose: "stack-domains",
      decisions: ALLOW,
    });
    const { challengeId, options } = asked.body as {
      challengeId: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    };
    // Another detected domain, confirmed for nextjs.org only.
    const res = await call(`/api/projects/${id}/stack/domains`, {
      decisions: [{ domain: "api.stripe.com", stackId: "stripe", decision: "allow" }],
      approval: { challengeId, response: auth.assert(options) },
    });
    expect(res.status).toBe(403);
    const decided = [...daemon.registry.runtime(id).store.since(0)].filter(
      (e) => e.type === "stack.domains.decided",
    );
    expect(decided).toEqual([]);
  });

  it("a mix of allow and deny needs the passkey; a set that widens nothing gets no challenge", async () => {
    const { id, call } = await start();
    const mixed = await call(`/api/projects/${id}/stack/domains`, {
      decisions: [
        { domain: "nextjs.org", stackId: "nextjs", decision: "allow" },
        { domain: "api.stripe.com", stackId: "stripe", decision: "deny" },
      ],
    });
    expect(mixed.status).toBe(403);
    const options = await call("/api/approvals/options", {
      projectId: id,
      purpose: "stack-domains",
      decisions: [{ domain: "api.stripe.com", stackId: "stripe", decision: "deny" }],
    });
    expect(options.status).toBe(409);
  });

  it("only detected domains of their stack can be decided", async () => {
    const { id, call } = await start();
    const res = await call(`/api/projects/${id}/stack/domains`, {
      decisions: [{ domain: "pastebin.com", stackId: "nextjs", decision: "deny" }],
    });
    expect(res.status).toBe(400);
  });
});
