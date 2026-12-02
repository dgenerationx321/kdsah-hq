import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Agent, HqEvent, SecretRef } from "@kdsah-hq/shared";
import { createMemorySecretStore } from "../../secrets/keychain.js";
import { blockedHosts, createSbxSandbox, envFile, sandboxName } from "./adapter.js";
import type { SbxResult } from "./runner.js";

/** Contract tests against the documented sbx CLI (ADR 0019); real sbx runs only at the gate run. */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const workspace = () => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-sbx-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

const agent = { id: "ravi", cli: "codex", sandboxMode: "sbx" } as unknown as Agent;

const fakeSbx = (answers: Record<string, string> = {}) => {
  const calls: { args: string[]; input?: string }[] = [];
  const run = (args: string[], options: { input?: string } = {}): Promise<SbxResult> => {
    calls.push({ args, ...(options.input === undefined ? {} : { input: options.input }) });
    const key = args.slice(0, 2).join(" ");
    return Promise.resolve({ code: 0, stdout: answers[key] ?? "", stderr: "" });
  };
  return { calls, run };
};

const sandbox = (fake: ReturnType<typeof fakeSbx>, domains: string[] = ["github.com"]) => {
  const events: HqEvent[] = [];
  const secrets = createMemorySecretStore();
  let now = 0;
  const adapter = createSbxSandbox({
    projectId: "shop-7f3a2c",
    run: fake.run,
    hqPort: () => 7420,
    allowlistFor: () => ({
      open: domains.includes("*"),
      entries: domains
        .filter((d) => d !== "*")
        .map((domain) => ({ domain, layer: "base" as const })),
    }),
    secrets,
    record: (e) => events.push(e),
    now: () => now,
  });
  return {
    adapter,
    events,
    secrets,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

describe("sbx sandbox (ADR 0019)", () => {
  it("creates the agent's sandbox once, with its allowlist and HQ itself, deny-by-default", async () => {
    const fake = fakeSbx({ "ls --json": "[]" });
    const s = sandbox(fake);
    const ws = workspace();
    await s.adapter.create(agent, ws);
    expect(fake.calls.map((c) => c.args)).toEqual([
      ["ls", "--json"],
      ["create", "--name", "hq-shop-7f3a2c-ravi", "codex", ws],
      [
        "policy",
        "allow",
        "network",
        "--sandbox",
        "hq-shop-7f3a2c-ravi",
        "github.com,localhost:7420",
      ],
    ]);
    // Already there: no second create.
    const again = fakeSbx({ "ls --json": JSON.stringify([{ name: "hq-shop-7f3a2c-ravi" }]) });
    await sandbox(again).adapter.create(agent, ws);
    expect(again.calls.some((c) => c.args[0] === "create")).toBe(false);
  });

  it("reconciles the network rules: adds new domains, removes revoked ones", async () => {
    const fake = fakeSbx({ "ls --json": "[]" });
    const s = sandbox(fake);
    await s.adapter.create(agent, workspace());
    fake.calls.length = 0;
    await s.adapter.applyNetwork(agent, ["github.com", "docs.stripe.com"]);
    await s.adapter.applyNetwork(agent, ["github.com"]);
    await s.adapter.applyNetwork(agent, ["*"]);
    expect(fake.calls.map((c) => c.args.slice(1).join(" "))).toEqual([
      "allow network --sandbox hq-shop-7f3a2c-ravi docs.stripe.com",
      "rm network --sandbox hq-shop-7f3a2c-ravi --resource docs.stripe.com",
      "allow network --sandbox hq-shop-7f3a2c-ravi **",
      "rm network --sandbox hq-shop-7f3a2c-ravi --resource github.com",
    ]);
  });

  it("runs the agent through sbx run with its environment in an owner-only file, not on the command line", async () => {
    const fake = fakeSbx({ "ls --json": "[]" });
    const s = sandbox(fake);
    const ws = workspace();
    const handle = await s.adapter.create(agent, ws);
    const command = handle.wrap?.(["codex", "-c", "x=1", "go"], {
      HQ_AGENT_TOKEN: "t".repeat(43),
      HQ_RESUME_PROMPT: "continue",
    });
    const envPath = join(ws, ".git", "kdsah-hq", "sbx.env");
    expect(command).toEqual([
      "sbx",
      "run",
      "--name",
      "hq-shop-7f3a2c-ravi",
      "--env-file",
      envPath,
      "--",
      "-c",
      "x=1",
      "go",
    ]);
    expect(command?.join(" ")).not.toContain("t".repeat(43));
    expect(readFileSync(envPath, "utf8")).toBe(
      `HQ_AGENT_TOKEN=${"t".repeat(43)}\nHQ_RESUME_PROMPT=continue\n`,
    );
    expect(() => envFile({ X: "a\nB=1" })).toThrow(/cannot be passed/u);
  });

  it("puts a known service's secret into sbx's store over stdin, and refuses unknown ones", async () => {
    const fake = fakeSbx();
    const s = sandbox(fake);
    await s.secrets.put("account:gh" as SecretRef, "ghp_secret_value_123");
    await s.adapter.setSecret({ agentId: "ravi" }, "GITHUB_TOKEN", "account:gh" as SecretRef);
    expect(fake.calls[0]).toEqual({
      args: ["secret", "set", "github", "--sandbox", "hq-shop-7f3a2c-ravi"],
      input: "ghp_secret_value_123",
    });
    expect(fake.calls[0]?.args.join(" ")).not.toContain("ghp_secret_value_123");
    await expect(
      s.adapter.setSecret("global", "STRIPE_KEY", "account:gh" as SecretRef),
    ).rejects.toThrow(/known services/u);
  });

  it("stops and removes the sandbox", async () => {
    const fake = fakeSbx();
    const s = sandbox(fake);
    await s.adapter.stop(agent);
    await s.adapter.destroy(agent);
    expect(fake.calls.map((c) => c.args)).toEqual([
      ["stop", "hq-shop-7f3a2c-ravi"],
      ["rm", "hq-shop-7f3a2c-ravi"],
    ]);
  });

  it("turns sbx's blocked-request log into network.blocked events, once a minute per host", async () => {
    const log = JSON.stringify([
      { host: "pastebin.com:443", decision: "blocked" },
      { host: "github.com", decision: "allowed" },
      { resource: "evil.example.com", action: "deny" },
    ]);
    const fake = fakeSbx({ "policy log": log });
    const s = sandbox(fake);
    expect(await s.adapter.pollBlocked(agent)).toBe(2);
    expect(await s.adapter.pollBlocked(agent)).toBe(0);
    s.advance(61_000);
    expect(await s.adapter.pollBlocked(agent)).toBe(2);
    expect(s.events[0]).toEqual({
      type: "network.blocked",
      agentId: "ravi",
      host: "pastebin.com",
      port: 443,
      via: "sbx",
    });
  });
});

describe("sbx helpers", () => {
  it("names sandboxes within sbx's limits", () => {
    expect(sandboxName("shop-7f3a2c", "ravi")).toBe("hq-shop-7f3a2c-ravi");
    expect(sandboxName("A".repeat(80), "ravi").length).toBeLessThanOrEqual(63);
    expect(sandboxName("x_y", "z")).toBe("hq-x-y-z");
  });

  it("reads blocked hosts from the log shapes it may have, and ignores the rest", () => {
    expect(blockedHosts(JSON.stringify({ entries: [{ domain: "a.com", blocked: true }] }))).toEqual(
      [{ host: "a.com" }],
    );
    expect(blockedHosts("not json")).toEqual([]);
    expect(blockedHosts(JSON.stringify({ unknown: 1 }))).toEqual([]);
  });
});
