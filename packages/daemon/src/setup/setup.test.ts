import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@kdsah-hq/adapters-git";
import { commitFile, createBareRemote, cloneRemote } from "@kdsah-hq/adapters-git/testing";
import type {
  GitProvider,
  RegisterProjectResult,
  SetupAccessView,
  SetupStateView,
} from "@kdsah-hq/shared";
import type { ProviderFactory } from "../git/providers.js";
import { createHarness } from "../testing/harness.js";

/** The setup wizard's backend (§1.17, ADR 0064), with local bare remotes and fake providers only. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/** The same folder however it is spelled (Windows short names such as RUNNER~1). */
const real = (path: string): string => realpathSync.native(path);

const AUTHOR = { name: "Asha", email: "asha@example.com" };

/** A provider factory whose repositories are local bare ones, and whose provider records protection. */
const fakeProviders = (dir: string) => {
  const calls: string[] = [];
  let protectedNow = false;
  const provider = {
    kind: "github",
    checkAccess: () =>
      Promise.resolve({
        canPush: true,
        canOpenPR: true,
        defaultBranch: "main",
        protected: protectedNow,
      }),
    protectDefaultBranch: () => {
      calls.push("protect");
      protectedNow = true;
      return Promise.resolve();
    },
  } as unknown as GitProvider;
  const factory: ProviderFactory = {
    forProject: (_id, project) => (project.remoteUrl === undefined ? undefined : provider),
    async createRepository(accountId, input) {
      calls.push(`create ${accountId} ${input.name} ${input.visibility}`);
      const bare = join(dir, `${input.name}.git`);
      await runGit(["init", "--quiet", "--bare", "--initial-branch", "main", bare], { cwd: dir });
      return { httpsUrl: bare, defaultBranch: "main" };
    },
  };
  return { factory, calls };
};

const start = async () => {
  const home = h.home();
  const work = h.home().root;
  mkdirSync(work, { recursive: true });
  const fake = fakeProviders(work);
  const daemon = await h.daemon(home, { providers: fake.factory, allowLocalRemotes: true });
  const call = async (path: string, body?: unknown, method?: string) => {
    const res = await h.api(daemon, path, {
      ...(method === undefined ? {} : { method }),
      ...(body === undefined ? {} : { body }),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const state = async (project?: string): Promise<SetupStateView> =>
    (await call(`/api/setup/state${project === undefined ? "" : `?project=${project}`}`))
      .body as SetupStateView;
  return { home, work, daemon, call, state, fake };
};

describe("setup state", () => {
  it("a fresh machine is a first run; finishing the wizard ends that", async () => {
    const { call, state } = await start();
    expect(await state()).toMatchObject({
      firstRun: true,
      sandboxMode: null,
      projects: 0,
      aiAccounts: 0,
      repoAccounts: 0,
      passkey: false,
      telegram: { connected: false, paired: false },
    });
    const done = await call("/api/setup/finish", {});
    expect(done.status).toBe(200);
    const after = await state();
    expect(after.firstRun).toBe(false);
    expect(after.finishedAt).toBe((done.body as { finishedAt: string }).finishedAt);
  });

  it("counts repository tokens and AI accounts, and reports one project", async () => {
    const { call, state } = await start();
    await call("/api/accounts", {
      provider: "github",
      kind: "pat",
      label: "gh",
      secret: "ghp_testtoken1234",
    });
    await call("/api/accounts", { provider: "anthropic", kind: "subscription", label: "Claude" });
    const repo = await h.repo("shop");
    const reg = await call("/api/projects", { path: repo });
    const id = (reg.body as RegisterProjectResult).project.id;
    expect(await state(id)).toMatchObject({
      repoAccounts: 1,
      aiAccounts: 1,
      projects: 1,
      project: { id, name: "shop", inputs: 0 },
    });
  });
});

describe("POST /api/setup/clone", () => {
  it("clones into HQ's home as projects/<id>/main, named after the repository", async () => {
    const { home, work, call } = await start();
    const bare = await createBareRemote({ dir: join(work, "shop-src") });
    const res = await call("/api/setup/clone", { url: bare });
    expect(res.status).toBe(201);
    const { project } = res.body as RegisterProjectResult;
    expect(project.name).toBe("remote");
    expect(real(project.repoRoot)).toBe(real(join(home.projectDir(project.id), "main")));
    expect(readFileSync(join(project.repoRoot, "README.md"), "utf8")).toContain("# Test project");
    // Nothing is left in the staging area.
    expect(
      readdirSync(dirname(home.projectDir(project.id))).filter((n) => n.startsWith(".clone-")),
    ).toEqual([]);
  });

  it("a repository whose committed project.json is a project here asks first, then opens it", async () => {
    const { work, call } = await start();
    const bare = await createBareRemote({ dir: join(work, "src") });
    const first = (await call("/api/setup/clone", { url: bare })).body as RegisterProjectResult;
    // The user commits HQ's project.json and pushes it.
    const clone = await cloneRemote(bare, join(work, "pusher"));
    mkdirSync(join(clone, ".kdsah-hq"), { recursive: true });
    writeFileSync(
      join(clone, ".kdsah-hq", "project.json"),
      readFileSync(join(first.project.repoRoot, ".kdsah-hq", "project.json")),
    );
    await commitFile(
      clone,
      ".kdsah-hq/project.json",
      readFileSync(join(clone, ".kdsah-hq", "project.json"), "utf8"),
    );
    await runGit(["push", "--quiet", "origin", "main"], { cwd: clone });

    const again = await call("/api/setup/clone", { url: bare });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({
      code: "PROJECT_REMOTE_EXISTS",
      existingId: first.project.id,
    });
    const open = await call("/api/setup/clone", { url: bare, onRemoteExists: "open-existing" });
    expect(open.status).toBe(200);
    expect((open.body as RegisterProjectResult).project.id).toBe(first.project.id);
  });

  it("answering open-existing for the same remote clones nothing; create-new keeps projects/<id>/main", async () => {
    const { home, work, call } = await start();
    const bare = await createBareRemote({ dir: join(work, "src") });
    const first = (await call("/api/setup/clone", { url: bare })).body as RegisterProjectResult;
    const again = await call("/api/setup/clone", { url: bare });
    expect(again.status).toBe(409);
    const open = await call("/api/setup/clone", { url: bare, onRemoteExists: "open-existing" });
    expect(open.status).toBe(200);
    expect((open.body as RegisterProjectResult).project.id).toBe(first.project.id);
    const folders = () =>
      readdirSync(dirname(home.projectDir("x"))).filter((n) => !n.startsWith("."));
    expect(folders()).toEqual([first.project.id]);
    const fresh = await call("/api/setup/clone", { url: bare, onRemoteExists: "create-new" });
    expect(fresh.status).toBe(201);
    const second = (fresh.body as RegisterProjectResult).project;
    expect(second.id).not.toBe(first.project.id);
    expect(real(second.repoRoot)).toBe(real(join(home.projectDir(second.id), "main")));
    expect(folders().sort()).toEqual([first.project.id, second.id].sort());
  });

  it("never sends a token to a host it is not for", async () => {
    const { call } = await start();
    const acct = await call("/api/accounts", {
      provider: "gitlab",
      kind: "pat",
      label: "gl",
      secret: "glpat-testtoken1234",
    });
    const res = await call("/api/setup/clone", {
      url: "https://github.com/acme/shop.git",
      accountId: (acct.body as { id: string }).id,
    });
    expect(res.status).toBe(400);
    expect((res.body as { message: string }).message).toContain("not for github.com");
  });

  it("refuses a plain http address (a token is never sent unencrypted)", async () => {
    const { call } = await start();
    const res = await call("/api/setup/clone", { url: "http://example.com/acme/shop.git" });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/setup/new", () => {
  it("creates the folder with a README and a first commit by the given author, and registers it", async () => {
    const { work, call } = await start();
    const res = await call("/api/setup/new", { parentDir: work, name: "notes", author: AUTHOR });
    expect(res.status).toBe(201);
    const dir = join(work, "notes");
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# notes\n");
    const log = await runGit(["log", "--format=%an <%ae>|%s"], { cwd: dir });
    expect(log.stdout.trim()).toBe("Asha <asha@example.com>|Start the project");
    // Nothing went into the repository's own git config.
    expect(readFileSync(join(dir, ".git", "config"), "utf8")).not.toContain("asha@example.com");
  });

  it("with a remote: created through the account, pushed, and registered with it", async () => {
    const { work, call, fake } = await start();
    const acct = await call("/api/accounts", {
      provider: "github",
      kind: "pat",
      label: "gh",
      secret: "ghp_testtoken1234",
    });
    const accountId = (acct.body as { id: string }).id;
    const res = await call("/api/setup/new", {
      parentDir: work,
      name: "shop",
      author: AUTHOR,
      remote: { accountId, visibility: "private" },
    });
    expect(res.status).toBe(201);
    expect(fake.calls).toContain(`create ${accountId} shop private`);
    const bare = join(work, "shop.git");
    const heads = await runGit(["branch", "--list", "main"], { cwd: bare });
    expect(heads.stdout).toContain("main");
  });

  it("a remote the API reports over plain http is refused before any push, and nothing is left", async () => {
    const home = h.home();
    const work = h.home().root;
    mkdirSync(work, { recursive: true });
    const providers: ProviderFactory = {
      forProject: () => undefined,
      createRepository: () =>
        Promise.resolve({ httpsUrl: "http://gitlab.corp/me/shop.git", defaultBranch: "main" }),
    };
    const daemon = await h.daemon(home, { providers });
    const acct = await h.api(daemon, "/api/accounts", {
      body: { provider: "gitlab", kind: "pat", label: "gl", secret: "glpat-testtoken1234" },
    });
    const accountId = ((await acct.json()) as { id: string }).id;
    const res = await h.api(daemon, "/api/setup/new", {
      body: {
        parentDir: work,
        name: "shop",
        author: AUTHOR,
        remote: { accountId, visibility: "private" },
      },
    });
    expect(res.status).not.toBe(201);
    expect(((await res.json()) as { message: string }).message).toContain("not https");
    expect(existsSync(join(work, "shop"))).toBe(false);
  });

  it("refuses a folder that is not empty, and a bad name", async () => {
    const { work, call } = await start();
    mkdirSync(join(work, "busy"));
    writeFileSync(join(work, "busy", "x.txt"), "x");
    expect(
      (await call("/api/setup/new", { parentDir: work, name: "busy", author: AUTHOR })).status,
    ).toBe(409);
    expect(
      (await call("/api/setup/new", { parentDir: work, name: "../up", author: AUTHOR })).status,
    ).toBe(400);
    expect(existsSync(join(work, "up"))).toBe(false);
  });
});

describe("a repository registered without a token (ADR 0070)", () => {
  it("is not connected until a token for its host is, and its test run is refused until then", async () => {
    const { call, state } = await start();
    const repo = await h.repo("shop", "https://github.com/acme/shop.git");
    const id = ((await call("/api/projects", { path: repo })).body as RegisterProjectResult).project
      .id;
    expect((await state(id)).project?.gitToken).toBe(false);
    // A local-only folder needs no token.
    const local = await h.repo("local-only");
    const localId = ((await call("/api/projects", { path: local })).body as RegisterProjectResult)
      .project.id;
    expect((await state(localId)).project?.gitToken).toBe(true);
    // The test run says so first (the repository step comes before the rest).
    const refused = await call(`/api/projects/${id}/setup/test-run`, { line: "Built with HQ." });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("Connect a github.com token");
    // A GitLab token does not count for a GitHub repository; a GitHub one does.
    await call("/api/accounts", {
      provider: "gitlab",
      kind: "pat",
      label: "gl",
      secret: "glpat-testtoken1234",
    });
    expect((await state(id)).project?.gitToken).toBe(false);
    await call("/api/accounts", {
      provider: "github",
      kind: "pat",
      label: "gh",
      secret: "ghp_testtoken1234",
    });
    expect((await state(id)).project?.gitToken).toBe(true);
  });
  it("counts a token limited to this project, not one limited to another; a self-hosted GitLab needs its own", async () => {
    const { call, state } = await start();
    const shop = await h.repo("shop", "https://github.com/acme/shop.git");
    const blog = await h.repo("blog", "https://github.com/acme/blog.git");
    const shopId = ((await call("/api/projects", { path: shop })).body as RegisterProjectResult)
      .project.id;
    const blogId = ((await call("/api/projects", { path: blog })).body as RegisterProjectResult)
      .project.id;
    await call("/api/accounts", {
      provider: "github",
      kind: "pat",
      label: "blog only",
      secret: "ghp_testtoken1234",
      projectId: blogId,
    });
    expect((await state(shopId)).project?.gitToken).toBe(false);
    expect((await state(blogId)).project?.gitToken).toBe(true);

    const own = await h.repo("own", "https://git.example.com/team/own.git");
    const ownId = ((await call("/api/projects", { path: own })).body as RegisterProjectResult)
      .project.id;
    const provider = (await state(ownId)).project?.provider;
    if (provider === "gitlab") {
      await call("/api/accounts", {
        provider: "gitlab",
        kind: "pat",
        label: "gitlab.com",
        secret: "glpat-testtoken1234",
      });
      expect((await state(ownId)).project?.gitToken).toBe(false);
      await call("/api/accounts", {
        provider: "gitlab",
        kind: "pat",
        label: "ours",
        secret: "glpat-testtoken5678",
        baseUrl: "https://git.example.com",
      });
      expect((await state(ownId)).project?.gitToken).toBe(true);
    } else {
      // A host HQ cannot tell is GitLab is not a git provider: nothing to connect.
      expect((await state(ownId)).project?.gitToken).toBe(true);
    }
  });
});

describe("access and branch protection", () => {
  it("reports the token's access and protects the default branch in one click", async () => {
    const { call, fake } = await start();
    const repo = await h.repo("shop", "https://github.com/acme/shop.git");
    const id = ((await call("/api/projects", { path: repo })).body as RegisterProjectResult).project
      .id;
    const access = await call(`/api/setup/projects/${id}/access`, {});
    expect(access.body).toEqual({
      canPush: true,
      canOpenPR: true,
      defaultBranch: "main",
      protected: false,
    });
    const done = await call(`/api/setup/projects/${id}/protect`, {});
    expect((done.body as SetupAccessView).protected).toBe(true);
    expect(fake.calls).toContain("protect");
  });

  it("a repository with no GitHub or GitLab remote says how to add one", async () => {
    const { call } = await start();
    const repo = await h.repo("local-only");
    const id = ((await call("/api/projects", { path: repo })).body as RegisterProjectResult).project
      .id;
    const res = await call(`/api/setup/projects/${id}/access`, {});
    expect(res.status).toBe(409);
  });
});
