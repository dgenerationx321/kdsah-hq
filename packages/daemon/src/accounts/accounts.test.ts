import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { HqError, type AccountSummary, type SecretRef } from "@kdsah-hq/shared";
import { createSecretRegistry } from "../log/secret-registry.js";
import { createKeychainSecretStore, createMemorySecretStore } from "../secrets/keychain.js";
import { createAgentWorld, fixtureEvent } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const SECRET = `sk-test-${randomBytes(12).toString("hex")}`;

describe("accounts API (§2.3, ADR 0010)", () => {
  it("keeps a secret only in the SecretStore and never returns it", async () => {
    const secrets = createMemorySecretStore();
    const daemon = await h.daemon(h.home(), { secretStore: secrets });
    const created = await h.api(daemon, "/api/accounts", {
      body: { provider: "anthropic", kind: "api_key", label: "Claude API", secret: SECRET },
    });
    expect(created.status).toBe(201);
    const text = await created.text();
    expect(text).not.toContain(SECRET);
    const account = JSON.parse(text) as AccountSummary;
    expect(account).toMatchObject({ provider: "anthropic", kind: "api_key", hasSecret: true });

    expect(await secrets.get(`account:${account.id}` as SecretRef)).toBe(SECRET);
    const rows = daemon.globalDb.sqlite.prepare("SELECT * FROM accounts").all();
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    expect(await daemon.accounts.secretOf(account.id)).toBe(SECRET);

    const listed = await h.api(daemon, "/api/accounts");
    const list = (await listed.json()) as AccountSummary[];
    expect(list).toEqual([expect.objectContaining({ id: account.id, hasSecret: true })]);
    expect(JSON.stringify(list)).not.toContain(SECRET);
  });

  it("stores no secret for logins the CLI keeps, and refuses bodies that do not fit", async () => {
    const daemon = await h.daemon(h.home());
    const sub = await h.api(daemon, "/api/accounts", {
      body: { provider: "anthropic", kind: "subscription", label: "Claude Max" },
    });
    expect(((await sub.json()) as AccountSummary).hasSecret).toBe(false);
    for (const body of [
      { provider: "github", kind: "api_key", label: "x", secret: "s" },
      { provider: "openai", kind: "api_key", label: "x" },
      {
        provider: "gitlab",
        kind: "pat",
        label: "x",
        secret: "s",
        baseUrl: "https://u:p@git.example.com",
      },
    ]) {
      expect((await h.api(daemon, "/api/accounts", { body })).status).toBe(400);
    }
  });

  it("keeps self-hosted GitLab and per-project tokens' metadata", async () => {
    const w = await createAgentWorld(h);
    const res = await h.api(w.daemon, "/api/accounts", {
      body: {
        provider: "gitlab",
        kind: "pat",
        label: "shop on our GitLab",
        secret: SECRET,
        baseUrl: "https://git.example.com/gitlab",
        projectId: w.project.id,
      },
    });
    expect(await res.json()).toMatchObject({
      baseUrl: "https://git.example.com/gitlab",
      projectId: w.project.id,
    });
  });
});

describe("sign-in queue (§1.6)", () => {
  it("lists agents with a CLI login until their sign-in is done", async () => {
    const w = await createAgentWorld(h);
    const created = await h.api(w.daemon, "/api/accounts", {
      body: { provider: "anthropic", kind: "subscription", label: "Claude Max" },
    });
    const account = (await created.json()) as AccountSummary;
    w.hire("tara", "qa");
    // A second agent on the subscription account (the hiring flow sets this in Phase 2).
    w.runtime.store.append(
      fixtureEvent("agent.hired", {
        agentId: "zoya",
        name: "Zoya",
        accountId: account.id,
        tokenHash: "c".repeat(64),
      }),
      { actor: "hq" },
    );
    const queue = async () =>
      (await (await h.api(w.daemon, `/api/projects/${w.project.id}/signin-queue`)).json()) as {
        agentId: string;
        status: string;
      }[];
    expect(await queue()).toEqual([expect.objectContaining({ agentId: "zoya", status: "needed" })]);
    w.runtime.store.append(
      fixtureEvent("account.signin", { agentId: "zoya", accountId: account.id, status: "done" }),
      { actor: "hq" },
    );
    expect(await queue()).toEqual([]);
  });
});

describe("OS keychain store", () => {
  const optedIn = process.env.KDSAH_TEST_KEYCHAIN === "1";
  const noKeychain = process.env.KDSAH_TEST_NO_KEYCHAIN === "1";

  it.runIf(optedIn)(
    "puts, reads and deletes a secret in the real OS keychain (CI only)",
    async () => {
      const store = createKeychainSecretStore({
        registry: createSecretRegistry(),
        service: `kdsah-hq-test-${randomBytes(4).toString("hex")}`,
      });
      const ref = "account:test" as SecretRef;
      await store.put(ref, SECRET);
      expect(await store.has(ref)).toBe(true);
      expect(await store.get(ref)).toBe(SECRET);
      await store.delete(ref);
      expect(await store.has(ref)).toBe(false);
    },
  );

  it.runIf(noKeychain)(
    "refuses to keep secrets without a keychain, with a fix (no file fallback)",
    async () => {
      const store = createKeychainSecretStore({ registry: createSecretRegistry() });
      const error: unknown = await store
        .put("account:test" as SecretRef, SECRET)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HqError);
      expect((error as HqError).code).toBe("SECRETS_UNAVAILABLE");
      expect((error as HqError).fix).toMatch(/keyring|sbx/i);
    },
  );

  it("registers every value it handles for log redaction", async () => {
    const registry = createSecretRegistry();
    const store = createMemorySecretStore(registry);
    await store.put("account:x" as SecretRef, SECRET);
    expect(registry.redact(`token=${SECRET}`)).not.toContain(SECRET);
  });
});

describe("keychain store behaviour (review of PR #21)", () => {
  const ref = "account:test" as SecretRef;

  it("asks for the Secret Service store on Linux, never the in-memory kernel keyring", async () => {
    const seen: unknown[] = [];
    class FakeEntry {
      constructor(_service: string, _user: string, options?: unknown) {
        seen.push(options);
      }
      setPassword() {
        return Promise.resolve();
      }
      getPassword() {
        return Promise.resolve(null);
      }
      deletePassword() {
        return Promise.resolve(true);
      }
    }
    const store = createKeychainSecretStore({
      registry: createSecretRegistry(),
      load: () => Promise.resolve(FakeEntry),
    });
    await store.put(ref, SECRET);
    expect(seen).toEqual([{ linux: { store: "secret-service" } }]);
  });

  it("reports a missing keychain and a keychain that does not answer, with a fix", async () => {
    // The constructor is where the library refuses when the Secret Service is missing.
    const Missing = function MissingEntry(): never {
      throw new Error("no secret service");
    };
    const missing = createKeychainSecretStore({
      registry: createSecretRegistry(),
      load: () => Promise.resolve(Missing as never),
    });
    expect(await missing.has(ref).catch((e: unknown) => (e as HqError).code)).toBe(
      "SECRETS_UNAVAILABLE",
    );

    class Hangs {
      setPassword(_v: string, signal?: AbortSignal) {
        return new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
      }
      getPassword() {
        return Promise.resolve(null);
      }
      deletePassword() {
        return Promise.resolve(true);
      }
    }
    const slow = createKeychainSecretStore({
      registry: createSecretRegistry(),
      load: () => Promise.resolve(Hangs as never),
      timeoutMs: 50,
    });
    const error = (await slow.put(ref, SECRET).catch((e: unknown) => e)) as HqError;
    expect(error.code).toBe("SECRETS_UNAVAILABLE");
    expect(error.message).toMatch(/did not answer/);
  });

  it("refuses secrets log redaction could miss or a keychain could not hold, and unknown projects", async () => {
    const daemon = await h.daemon(h.home());
    const post = (body: unknown) => h.api(daemon, "/api/accounts", { body });
    expect(
      (await post({ provider: "github", kind: "pat", label: "x", secret: "short" })).status,
    ).toBe(400);
    expect(
      (await post({ provider: "github", kind: "pat", label: "x", secret: "a".repeat(1025) }))
        .status,
    ).toBe(400);
    expect(
      (
        await post({
          provider: "github",
          kind: "pat",
          label: "x",
          secret: SECRET,
          projectId: "nope-abcdef",
        })
      ).status,
    ).toBe(404);
  });

  it("serves the sign-in queue even when the keychain is unavailable", async () => {
    const broken = createKeychainSecretStore({
      registry: createSecretRegistry(),
      load: () => Promise.reject(new Error("no keychain")),
    });
    const w = await createAgentWorld(h, { secretStore: broken });
    const res = await h.api(w.daemon, `/api/projects/${w.project.id}/signin-queue`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });
});
