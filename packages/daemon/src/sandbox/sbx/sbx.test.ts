import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Agent, HqEvent, SecretRef } from "@kdsah-hq/shared";
import { createMemorySecretStore } from "../../secrets/keychain.js";
import { blockedHosts, createSbxSandbox, envFile, ruleResources, sandboxName } from "./adapter.js";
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
  });
  return { adapter, events, secrets };
};

describe("sbx sandbox (ADR 0019)", () => {
  it("creates the agent's sandbox once, with rules for its allowlist and HQ itself", async () => {
    const fake = fakeSbx({ "ls --json": "[]", "policy ls": "[]" });
    const s = sandbox(fake);
    const ws = workspace();
    await s.adapter.create(agent, ws);
    expect(fake.calls.map((c) => c.args)).toEqual([
      ["ls", "--json"],
      ["create", "--name", "hq-shop-7f3a2c-ravi", "codex", ws],
      [
        "policy",
        "ls",
        "hq-shop-7f3a2c-ravi",
        "--json",
        "--type",
        "network",
        "--decision",
        "allow",
        "--created-via",
        "added",
      ],
      [
        "policy",
        "allow",
        "network",
        "--sandbox",
        "hq-shop-7f3a2c-ravi",
        "github.com,localhost:7420",
      ],
      ["policy", "log", "hq-shop-7f3a2c-ravi", "--json"],
    ]);
    // Already there: no second create.
    const again = fakeSbx({
      "ls --json": JSON.stringify([{ name: "hq-shop-7f3a2c-ravi" }]),
      "policy ls": "[]",
    });
    await sandbox(again).adapter.create(agent, ws);
    expect(again.calls.some((c) => c.args[0] === "create")).toBe(false);
  });

  it("reconciles the network rules: adds new domains, removes revoked ones", async () => {
    const fake = fakeSbx({ "ls --json": "[]", "policy ls": "[]" });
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

  it("after a daemon restart, removes rules the sandbox still has but the agent no longer may use", async () => {
    // The sandbox outlived the daemon with an expired grant, an old open-mode rule and an old HQ port.
    const fake = fakeSbx({
      "ls --json": JSON.stringify([{ name: "hq-shop-7f3a2c-ravi" }]),
      "policy ls": JSON.stringify({
        rules: [
          { id: "r1", resources: ["github.com", "docs.stripe.com"] },
          { id: "r2", resource: "**,localhost:7000" },
        ],
      }),
    });
    await sandbox(fake).adapter.create(agent, workspace());
    const changes = fake.calls
      .filter((c) => c.args[1] === "allow" || c.args[1] === "rm")
      .map((c) => c.args.at(-1));
    expect(changes).toEqual(["localhost:7420", "docs.stripe.com", "**", "localhost:7000"]);
  });

  it("after a restart with the session still running, the first poll only remembers the history", async () => {
    const fake = fakeSbx({
      "policy log": JSON.stringify([{ host: "old.example.com", decision: "blocked", count: 2 }]),
    });
    const s = sandbox(fake);
    expect(await s.adapter.pollBlocked(agent)).toBe(0);
    expect(s.events).toEqual([]);
  });

  it("refuses to start when it cannot read the sandbox's rules (fails closed)", async () => {
    const fake = fakeSbx({ "ls --json": "[]", "policy ls": "not json" });
    await expect(sandbox(fake).adapter.create(agent, workspace())).rejects.toThrow(
      /could not read the network rules/u,
    );
  });

  it("runs the agent through sbx run with its environment in an owner-only file, not on the command line", async () => {
    const fake = fakeSbx({ "ls --json": "[]", "policy ls": "[]" });
    const s = sandbox(fake);
    const ws = workspace();
    const handle = await s.adapter.create(agent, ws);
    const command = handle.wrap?.(["codex", "-c", "x=1", "go"], {
      HQ_AGENT_TOKEN: "t".repeat(43),
      HQ_RESUME_PROMPT: "Continue M1-T03.\n\nYou were on step 2.",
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
      `HQ_AGENT_TOKEN=${"t".repeat(43)}\nHQ_RESUME_PROMPT_B64=${Buffer.from("Continue M1-T03.\n\nYou were on step 2.").toString("base64")}\n`,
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

  it("turns new blocked requests into network.blocked events, never the old history again", async () => {
    const answers: Record<string, string> = {
      "ls --json": "[]",
      "policy ls": "[]",
      // History from before this session: not news.
      "policy log": JSON.stringify([{ host: "old.example.com", decision: "blocked", count: 4 }]),
    };
    const fake = fakeSbx(answers);
    const s = sandbox(fake);
    await s.adapter.create(agent, workspace());
    expect(await s.adapter.pollBlocked(agent)).toBe(0);
    answers["policy log"] = JSON.stringify([
      { host: "old.example.com", decision: "blocked", count: 4 },
      { host: "pastebin.com:443", decision: "blocked", count: 1 },
      { host: "github.com", decision: "allowed", count: 9 },
      { resource: "evil.example.com", action: "deny" },
    ]);
    expect(await s.adapter.pollBlocked(agent)).toBe(2);
    expect(await s.adapter.pollBlocked(agent)).toBe(0); // the same log again: nothing new
    answers["policy log"] = JSON.stringify([
      { host: "old.example.com", decision: "blocked", count: 5 },
      { host: "pastebin.com:443", decision: "blocked", count: 1 },
    ]);
    expect(await s.adapter.pollBlocked(agent)).toBe(1); // old.example.com was tried again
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
    // Changed names carry a hash of the real ids, so they never collide.
    expect(sandboxName("x_y", "z")).toMatch(/^hq-x-y-z-[0-9a-f]{8}$/u);
    expect(sandboxName("x_y", "z")).not.toBe(sandboxName("x-y", "z"));
    expect(sandboxName("p".repeat(70), "a")).not.toBe(sandboxName("p".repeat(70), "b"));
    expect(sandboxName("p".repeat(70), "a")).toMatch(/^[a-z0-9-]{2,63}$/u);
  });

  it("reads blocked hosts from the log shapes it may have, and ignores the rest", () => {
    expect(blockedHosts(JSON.stringify({ entries: [{ domain: "a.com", blocked: true }] }))).toEqual(
      [{ host: "a.com" }],
    );
    expect(blockedHosts("not json")).toEqual([]);
    expect(
      blockedHosts(JSON.stringify([{ host: "b.com", status: "denied", requests: 3 }])),
    ).toEqual([{ host: "b.com", count: 3 }]);
    expect(blockedHosts(JSON.stringify({ unknown: 1 }))).toEqual([]);
  });

  it("reads rule resources from the shapes sbx policy ls may have", () => {
    expect(ruleResources(JSON.stringify([{ resources: "a.com, b.com" }]))).toEqual(
      new Set(["a.com", "b.com"]),
    );
    expect(
      ruleResources(JSON.stringify({ policies: [{ rules: [{ resource: "c.com" }] }] })),
    ).toEqual(new Set(["c.com"]));
    expect(ruleResources("{")).toBeUndefined();
    // Entries in a shape HQ cannot read: fail closed, never "no rules".
    expect(ruleResources(JSON.stringify([{ domains: ["x.com"] }]))).toBeUndefined();
    expect(ruleResources("[]")).toEqual(new Set());
  });
});
