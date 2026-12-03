import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import type { ProjectSettings, SettingsView } from "@kdsah-hq/shared";
import { createAgentWorld, type AgentWorld } from "../testing/agent-world.js";
import { putSettings } from "../testing/approvals-kit.js";
import { createHarness } from "../testing/harness.js";

/** Project settings (§2.3, OQ-28, ADR 0043). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const get = async (w: AgentWorld): Promise<SettingsView> =>
  (await (await h.api(w.daemon, `/api/projects/${w.project.id}/settings`)).json()) as SettingsView;

/** The project's settings (seeded at registration). */
const seeded = async (w: AgentWorld): Promise<ProjectSettings> => {
  const { settings } = await get(w);
  if (settings === null) throw new Error("the project has no settings");
  return settings;
};

const withLimits = (s: ProjectSettings, limits: Partial<ProjectSettings["limits"]>) => ({
  ...s,
  limits: { ...s.limits, ...limits },
});

/** A passkey approval for `settings`, asked while the project has its current settings. */
const approvalFor = async (w: AgentWorld, settings: ProjectSettings) => {
  const asked = await h.api(w.daemon, "/api/approvals/options", {
    body: { projectId: w.project.id, purpose: "settings", settings },
  });
  expect(asked.status).toBe(200);
  const { challengeId, options } = (await asked.json()) as {
    challengeId: string;
    options: PublicKeyCredentialRequestOptionsJSON;
  };
  return { challengeId, response: w.passkey.assert(options) };
};

describe("project settings", () => {
  it("are seeded from the committed files and read back with no drift", async () => {
    const w = await createAgentWorld(h);
    expect(await get(w)).toMatchObject({
      settings: {
        mode: "copilot",
        limits: { maxParallel: 3, maxGateRounds: 3 },
        network: { preset: "balanced", project: [] },
      },
      source: "file",
      fileDiffers: false,
    });
  });

  it("applies a narrowing change at once, without a passkey", async () => {
    const w = await createAgentWorld(h);
    const settings = await seeded(w);
    const narrower = withLimits(settings, { maxParallel: 1 });
    const res = await putSettings(h, w.daemon, w.project.id, narrower);
    expect(res.status).toBe(200);
    expect(((await res.json()) as SettingsView).source).toBe("user");
    expect(w.daemon.registry.config(w.project.id)?.limits.maxParallel).toBe(1);
    const last = [...w.runtime.store.since(0)].at(-1);
    expect(last).toMatchObject({ type: "settings.changed", source: "user", actor: "user" });
    // The same values again record nothing.
    const before = w.runtime.lastEventId();
    await putSettings(h, w.daemon, w.project.id, narrower);
    expect(w.runtime.lastEventId()).toBe(before);
  });

  it("refuses a widening change without the passkey, naming what widens; accepts it with one", async () => {
    const w = await createAgentWorld(h);
    const settings = await seeded(w);
    const wider = { ...withLimits(settings, { maxParallel: 6 }), mode: "autopilot" as const };
    const refused = await putSettings(h, w.daemon, w.project.id, wider);
    expect(refused.status).toBe(403);
    const body = (await refused.json()) as { code: string; message: string };
    expect(body.code).toBe("APPROVAL_REQUIRED");
    expect(body.message).toMatch(/Autopilot turned on; more agents may work in parallel/u);
    expect(w.daemon.registry.settings(w.project.id)?.mode).toBe("copilot");
    expect((await putSettings(h, w.daemon, w.project.id, wider, w.passkey)).status).toBe(200);
    expect(w.daemon.registry.config(w.project.id)?.mode).toBe("autopilot");
    // The audit records which passkey confirmed it, right before the change (ADR 0045).
    const [confirmed, changed] = [...w.runtime.store.since(0)].slice(-2);
    expect(confirmed).toMatchObject({ type: "approval.confirmed", scope: "settings" });
    expect(changed).toMatchObject({ type: "settings.changed", source: "user" });
  });

  it("binds the passkey to exactly one change from exactly the current settings", async () => {
    const w = await createAgentWorld(h);
    const settings = await seeded(w);
    const url = `/api/projects/${w.project.id}/settings`;
    // Approved for 6 parallel agents, used for 9: refused.
    const forSix = await approvalFor(w, withLimits(settings, { maxParallel: 6 }));
    const nine = await h.api(w.daemon, url, {
      method: "PUT",
      body: { settings: withLimits(settings, { maxParallel: 9 }), approval: forSix },
    });
    expect(nine.status).toBe(403);
    // Approved from the old settings, used after another change landed: refused.
    const forSixAgain = await approvalFor(w, withLimits(settings, { maxParallel: 6 }));
    await putSettings(h, w.daemon, w.project.id, withLimits(settings, { maxGateRounds: 2 }));
    const stale = await h.api(w.daemon, url, {
      method: "PUT",
      body: {
        settings: withLimits(settings, { maxParallel: 6, maxGateRounds: 2 }),
        approval: forSixAgain,
      },
    });
    expect(stale.status).toBe(403);
    expect(w.daemon.registry.settings(w.project.id)?.limits.maxParallel).toBe(3);
    // No challenge for a change that needs none.
    const none = await h.api(w.daemon, "/api/approvals/options", {
      body: { projectId: w.project.id, purpose: "settings", settings: await seeded(w) },
    });
    expect(none.status).toBe(409);
  });

  it("shows a later change of the committed files and applies it only when the user accepts it", async () => {
    const w = await createAgentWorld(h);
    const repo = w.daemon.registry.get(w.project.id).repoRoot;
    const path = join(repo, ".kdsah-hq", "project.json");
    const json = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...json, limits: { maxParallel: 1 } }));
    const view = await get(w);
    expect(view.fileDiffers).toBe(true);
    expect(view.settings?.limits.maxParallel).toBe(3);
    if (!("hash" in view.file)) throw new Error("files unreadable");
    const { settings, hash } = view.file;
    // Accepting means taking the files' values exactly, as they are now.
    const other = withLimits(settings, { maxParallel: 2 });
    expect((await putSettings(h, w.daemon, w.project.id, other, undefined, hash)).status).toBe(400);
    const wrongHash = "b".repeat(64);
    expect(
      (await putSettings(h, w.daemon, w.project.id, settings, undefined, wrongHash)).status,
    ).toBe(409);
    expect((await putSettings(h, w.daemon, w.project.id, settings, undefined, hash)).status).toBe(
      200,
    );
    const after = await get(w);
    expect(after.fileDiffers).toBe(false);
    expect(after.settings?.limits.maxParallel).toBe(1);
    // A broken file is reported, never guessed from.
    writeFileSync(path, "{ broken");
    const broken = await get(w);
    expect("error" in broken.file).toBe(true);
    expect(broken.fileDiffers).toBe(false);
    expect(broken.settings?.limits.maxParallel).toBe(1);
  });

  it("validates the body and the project", async () => {
    const w = await createAgentWorld(h);
    const settings = await seeded(w);
    const url = `/api/projects/${w.project.id}/settings`;
    const bad = await h.api(w.daemon, url, {
      method: "PUT",
      body: { settings: { ...settings, network: { preset: "wide", project: [] } } },
    });
    expect(bad.status).toBe(400);
    const domain = await h.api(w.daemon, url, {
      method: "PUT",
      body: {
        settings: { ...settings, network: { preset: "strict", project: ["https://x.com"] } },
      },
    });
    expect(domain.status).toBe(400);
    expect((await h.api(w.daemon, "/api/projects/nope-000000/settings")).status).toBe(404);
  });
});
