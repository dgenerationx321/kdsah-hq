import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "@kdsah-hq/adapters-git";
import type { AccountSummary, Agent, HqEvent, ProjectSummary } from "@kdsah-hq/shared";
import type { AccountRepository } from "../accounts/repository.js";
import { createProviderFactory, repoLocation } from "../git/providers.js";
import { resolveHome } from "../home.js";
import type { NetworkService } from "../network/network.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { createMemorySecretStore } from "../secrets/keychain.js";
import { createHarness } from "../testing/harness.js";
import type { SbxResult } from "../sandbox/sbx/runner.js";
import { createRealWiring, type WiringContext } from "./real-wiring.js";

/** P1-15: the daemon's real wiring, with injected fetch and sbx (no network, no real accounts). */

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const project = (over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id: "shop-7f3a2c",
  name: "shop",
  repoRoot: "/work/shop",
  remoteUrl: "https://github.com/acme/shop.git",
  provider: "github",
  status: "active",
  priority: 0,
  createdAt: "2026-12-01T00:00:00Z",
  ...over,
});

const account = (over: Partial<AccountSummary> = {}): AccountSummary => ({
  id: "acc-1",
  provider: "github",
  kind: "pat",
  label: "acme",
  hasSecret: true,
  createdAt: "2026-12-01T00:00:00Z",
  ...over,
});

const accountsOf = (list: AccountSummary[], secret = "token-value"): AccountRepository =>
  ({
    list: () => Promise.resolve(list),
    secretOf: (id: string) =>
      Promise.resolve(list.some((a) => a.id === id) ? `${secret}-${id}` : undefined),
  }) as unknown as AccountRepository;

/** Answers every call with `body` and records where it went and with which token. */
const recordingFetch = (body: unknown, headers: Record<string, string> = {}) => {
  const calls: { url: string; auth: string | undefined }[] = [];
  const fetchFn: FetchLike = (url, init) => {
    const h = init.headers as Record<string, string>;
    calls.push({ url, auth: h.authorization ?? h["private-token"] });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json", ...headers },
      }),
    );
  };
  return { calls, fetchFn };
};

describe("git providers for projects", () => {
  it("reads where the repository lives from its https remote only", () => {
    expect(repoLocation(project())).toEqual({
      kind: "github",
      host: "github.com",
      path: "acme/shop",
    });
    // An SSH remote is the same repository; agents reach it over https.
    expect(repoLocation(project({ remoteUrl: "git@github.com:acme/shop.git" }))).toEqual({
      kind: "github",
      host: "github.com",
      path: "acme/shop",
    });
    expect(repoLocation(project({ remoteUrl: "http://github.com/acme/shop" }))).toBeUndefined();
    expect(repoLocation(project({ remoteUrl: "/srv/git/shop.git" }))).toBeUndefined();
    expect(repoLocation(project({ provider: undefined }))).toBeUndefined();
  });

  it("finds the account on each call, so a token connected later is used", async () => {
    const list: AccountSummary[] = [];
    const accounts = {
      list: () => Promise.resolve(list),
      secretOf: () => Promise.resolve("ghp_secret"),
    } as unknown as AccountRepository;
    const gh = recordingFetch([]);
    const provider = createProviderFactory({ accounts, fetch: gh.fetchFn }).forProject(
      "shop-7f3a2c",
      project(),
    );
    await expect(provider?.listPullRequests()).rejects.toMatchObject({ code: "NOT_FOUND" });
    list.push(account());
    expect(await provider?.listPullRequests()).toEqual([]);
    expect(gh.calls[0]).toEqual({
      url: "https://api.github.com/repos/acme/shop/pulls?state=all&sort=updated&direction=desc&per_page=100",
      auth: "Bearer ghp_secret",
    });
  });

  it("addresses a self-hosted GitLab under a path prefix with its project path", async () => {
    const gl = recordingFetch([]);
    const provider = createProviderFactory({
      accounts: accountsOf([
        account({ provider: "gitlab", baseUrl: "https://git.example.com/gitlab" }),
      ]),
      fetch: gl.fetchFn,
    }).forProject(
      "shop-7f3a2c",
      project({
        provider: "gitlab",
        remoteUrl: "https://git.example.com/gitlab/acme/web/shop.git",
      }),
    );
    expect(provider?.kind).toBe("gitlab");
    await provider?.listPullRequests();
    expect(gl.calls[0]?.url).toMatch(
      /^https:\/\/git\.example\.com\/gitlab\/api\/v4\/projects\/acme%2Fweb%2Fshop\/merge_requests\?/u,
    );
    expect(gl.calls[0]?.auth).toBe("token-value-acc-1");
  });

  it("shares one rate budget per account across its projects", async () => {
    const low = { "x-ratelimit-remaining": "50", "x-ratelimit-reset": "9999999999" };
    const gh = recordingFetch([], low);
    const factory = createProviderFactory({ accounts: accountsOf([account()]), fetch: gh.fetchFn });
    const shop = factory.forProject("shop-7f3a2c", project());
    const blog = factory.forProject(
      "blog-1a2b3c",
      project({ id: "blog-1a2b3c", remoteUrl: "https://github.com/acme/blog.git" }),
    );
    await shop?.listPullRequests(); // learns: 50 left, below the reserve of 100
    await expect(blog?.listPullRequests()).rejects.toMatchObject({
      code: "PROVIDER_RATE_LIMITED",
    });
    expect(gh.calls).toHaveLength(1);
  });
});

const agent = (over: Partial<Agent> = {}): Agent =>
  ({
    id: "ravi",
    name: "Ravi",
    role: "backend",
    cli: "codex",
    sandboxMode: "lite",
    status: "idle",
    createdAt: "2026-12-01T00:00:00Z",
    ...over,
  }) as Agent;

const context = (summary: ProjectSummary = project()) => {
  const root = mkdtempSync(join(tmpdir(), "kdsah-wiring-"));
  dirs.push(root);
  const home = resolveHome({ KDSAH_HQ_HOME: root });
  mkdirSync(home.projectLogsDir(summary.id), { recursive: true });
  const events: HqEvent[] = [];
  /** The agents' live allowlist (a grant or expiry changes it). */
  const domains = ["github.com"];
  const ctx: WiringContext = {
    home,
    registry: {
      get: () => summary,
      runtime: () => ({ store: { append: (e: HqEvent) => events.push(e) } }),
    } as unknown as ProjectRegistry,
    accounts: accountsOf([account()]),
    network: {
      allowlistFor: () => ({
        open: false,
        entries: domains.map((domain) => ({ domain, layer: "base" })),
      }),
    } as unknown as NetworkService,
    secrets: createMemorySecretStore(),
    port: () => 7420,
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: vi.fn(),
    },
  };
  return { ctx, events, domains };
};

const tokens = { tokenFor: () => "t".repeat(43) };

describe("real agent wiring (P1-15)", () => {
  it("does not run a project without an https GitHub or GitLab remote", () => {
    const { ctx } = context(project({ remoteUrl: "/srv/git/shop.git" }));
    const wiring = createRealWiring(ctx, { platform: "linux", trustFolder: vi.fn() });
    expect(wiring.forProject("shop-7f3a2c", tokens)).toBeUndefined();
    void wiring.close?.();
  });

  it("chooses the adapter by each agent's CLI and the sandbox by its mode", () => {
    const { ctx } = context();
    const wiring = createRealWiring(ctx, { platform: "linux", trustFolder: vi.fn() });
    const runtime = wiring.forProject("shop-7f3a2c", tokens);
    expect(runtime?.adapterFor(agent({ cli: "codex" })).id).toBe("codex");
    expect(runtime?.adapterFor(agent({ cli: "claude-code" })).id).toBe("claude-code");
    expect(runtime?.sandboxFor?.(agent({ sandboxMode: "lite" }))?.mode).toBe("lite");
    expect(runtime?.sandboxFor?.(agent({ sandboxMode: "sbx" }))?.mode).toBe("sbx");
    expect(runtime?.sessionHost.kind).toBe("tmux");
    expect(runtime?.remote).toBe("https://github.com/acme/shop.git");
    expect(wiring.pollMs).toBe(10_000);
    void wiring.close?.();
  });

  it("uses node-pty sessions on Windows", () => {
    const { ctx } = context();
    const wiring = createRealWiring(ctx, { platform: "win32", trustFolder: vi.fn() });
    expect(wiring.forProject("shop-7f3a2c", tokens)?.sessionHost.kind).toBe("pty");
    void wiring.close?.();
  });

  it("keeps sbx sandboxes in step with their agents' allowlists until the agents stop", async () => {
    vi.useFakeTimers();
    const calls: string[][] = [];
    const sbxRunner = (args: string[]): Promise<SbxResult> => {
      calls.push(args);
      const key = args.slice(0, 2).join(" ");
      const stdout = key === "ls --json" || key === "policy ls" || key === "policy log" ? "[]" : "";
      return Promise.resolve({ code: 0, stdout, stderr: "" });
    };
    const { ctx, events, domains } = context();
    let port = 7420;
    ctx.port = () => port;
    const wiring = createRealWiring(ctx, {
      platform: "linux",
      sbxRunner,
      sbxSyncMs: 1_000,
      trustFolder: vi.fn(),
    });
    const runtime = wiring.forProject("shop-7f3a2c", tokens);
    const sbxAgent = agent({ sandboxMode: "sbx" });
    const sandbox = runtime?.sandboxFor?.(sbxAgent);
    const workspace = mkdtempSync(join(tmpdir(), "kdsah-ws-"));
    dirs.push(workspace);
    mkdirSync(join(workspace, ".git"), { recursive: true });
    await sandbox?.create(sbxAgent, workspace);
    const step = async (): Promise<string[]> => {
      calls.length = 0;
      await vi.advanceTimersByTimeAsync(1_000);
      return calls.map((c) => c.slice(1).join(" "));
    };
    expect(await step()).toEqual(["log hq-shop-7f3a2c-ravi --json"]); // nothing changed
    // A grant reaches the sandbox within one interval, and so does its expiry.
    domains.push("docs.stripe.com");
    expect(await step()).toEqual([
      "allow network --sandbox hq-shop-7f3a2c-ravi docs.stripe.com",
      "log hq-shop-7f3a2c-ravi --json",
    ]);
    domains.pop();
    expect(await step()).toEqual([
      "rm network --sandbox hq-shop-7f3a2c-ravi --resource docs.stripe.com",
      "log hq-shop-7f3a2c-ravi --json",
    ]);
    await sandbox?.stop(sbxAgent);
    expect(await step()).toEqual([]);
    // A session that outlived the daemon joins the sync again, without old blocks becoming events.
    expect(await sandbox?.reattach?.(sbxAgent, workspace)).toBe(true);
    expect(await step()).toContain("log hq-shop-7f3a2c-ravi --json");
    expect(events).toEqual([]);
    // HQ listening on another port: the session's config cannot reach it, so it restarts instead.
    port = 8420;
    expect(await sandbox?.reattach?.(sbxAgent, workspace)).toBe(false);
    await wiring.close?.();
    expect(await step()).toEqual([]);
  });

  it("runs a project with an SSH remote, cloning it over https", () => {
    const { ctx } = context(project({ remoteUrl: "git@github.com:acme/shop.git" }));
    const wiring = createRealWiring(ctx, { platform: "linux", trustFolder: vi.fn() });
    expect(wiring.forProject("shop-7f3a2c", tokens)?.remote).toBe(
      "https://github.com/acme/shop.git",
    );
    void wiring.close?.();
  });
});

describe("daemon with a wiring factory", () => {
  it("builds the wiring from its own services, with the port it bound, and closes it on stop", async () => {
    const h = createHarness();
    try {
      let seen: WiringContext | undefined;
      const close = vi.fn();
      const daemon = await h.daemon(h.home(), {
        agents: (ctx) => {
          seen = ctx;
          return { forProject: () => undefined, close };
        },
      });
      expect(seen?.port()).toBe(daemon.port);
      expect(seen?.accounts).toBe(daemon.accounts);
      expect(seen?.registry).toBe(daemon.registry);
      await daemon.stop();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      await h.cleanup();
    }
  });
});
