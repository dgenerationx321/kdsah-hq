import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ProjectIdSchema,
  ProjectJsonSchema,
  type ProjectSnapshot,
  type ProjectSummary,
  type RegisterProjectConflict,
  type RegisterProjectResult,
} from "@kdsah-hq/shared";
import { createHarness } from "../testing/harness.js";
import { detectProvider, mintProjectId, remoteKey, slugify, stripCredentials } from "./identity.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const readConfig = (repo: string) =>
  ProjectJsonSchema.parse(
    JSON.parse(readFileSync(join(repo, ".kdsah-hq", "project.json"), "utf8")),
  );

describe("project identity helpers", () => {
  it("slugify folder names into the id prefix", () => {
    expect(slugify("Shop Kart!")).toBe("shop-kart");
    expect(slugify("---")).toBe("project");
    expect(slugify("x".repeat(50))).toHaveLength(30);
  });

  it("mint valid, unique ids that do not depend on the folder alone", () => {
    const a = mintProjectId("/work/shopkart");
    const b = mintProjectId("/other/shopkart");
    expect(ProjectIdSchema.safeParse(a).success).toBe(true);
    expect(a).toMatch(/^shopkart-[0-9a-f]{6}$/);
    expect(a).not.toBe(b);
  });

  it.each([
    ["git@github.com:Kumar/Shop.git", "github.com/kumar/shop"],
    ["https://github.com/kumar/shop", "github.com/kumar/shop"],
    ["https://user:tok@github.com/kumar/shop.git/", "github.com/kumar/shop"],
    ["ssh://git@github.com/kumar/shop", "github.com/kumar/shop"],
    ["/srv/git/shop.git", "srv/git/shop"],
  ])("normalise %s to %s", (url, key) => {
    expect(remoteKey(url)).toBe(key);
  });

  it("compare local paths case-insensitively only where the filesystem is (Windows, macOS)", () => {
    const insensitive = process.platform === "win32" || process.platform === "darwin";
    expect(remoteKey("C:\\git\\Shop.git")).toBe(insensitive ? "c:/git/shop" : "C:/git/Shop");
    expect(remoteKey("/srv/git/App.git") === remoteKey("/srv/git/app.git")).toBe(insensitive);
  });

  it("detect providers only when the host says so", () => {
    expect(detectProvider("git@github.com:kumar/shop.git")).toEqual({
      kind: "github",
      repo: "kumar/shop",
    });
    expect(detectProvider("https://gitlab.example.com/group/sub/repo.git")).toEqual({
      kind: "gitlab",
      repo: "group/sub/repo",
      baseUrl: "https://gitlab.example.com",
    });
    expect(detectProvider("https://git.example.com/a/b.git")).toBeUndefined();
    expect(detectProvider("/srv/git/shop.git")).toBeUndefined();
  });

  it("strip credentials from remote URLs", () => {
    expect(stripCredentials("https://user:secret@github.com/a/b.git")).toBe(
      "https://github.com/a/b.git",
    );
  });
});

describe("POST /api/projects", () => {
  it("registers a repo: writes project.json, stores the project and records project.created", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("Shop Kart", "https://user:tok@github.com/kumar/shopkart.git");
    const response = await h.api(daemon, "/api/projects", { body: { path: repo } });
    expect(response.status).toBe(201);
    const { project, created } = (await response.json()) as RegisterProjectResult;
    expect(created).toBe(true);
    expect(project.id).toMatch(/^shop-kart-[0-9a-f]{6}$/);
    expect(project.remoteUrl).toBe("https://github.com/kumar/shopkart.git");

    const config = readConfig(repo);
    expect(config).toMatchObject({
      id: project.id,
      name: "Shop Kart",
      provider: { kind: "github", repo: "kumar/shopkart" },
      defaultBranch: "main",
      mode: "copilot",
    });
    const events = [...daemon.registry.runtime(project.id).store.since(0)];
    expect(events.map((e) => [e.type, e.actor])).toEqual([
      ["project.created", "user"],
      // The settings, seeded from the files just written (ADR 0043).
      ["settings.changed", "hq"],
    ]);
    expect(JSON.stringify(events)).not.toContain("tok@");
  });

  it("config() follows project.json for identity and checks; mode and limits come from the settings (ADR 0043)", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("cfg");
    const { project } = (await (
      await h.api(daemon, "/api/projects", { body: { path: repo } })
    ).json()) as RegisterProjectResult;
    const path = join(repo, ".kdsah-hq", "project.json");
    const good = readFileSync(path, "utf8");
    expect(daemon.registry.config(project.id)?.limits.maxParallel).toBe(3);
    const config = readConfig(repo);
    // A later edit of the committed file is not applied by itself (OQ-28): Settings shows it instead.
    writeFileSync(
      path,
      JSON.stringify({
        ...config,
        checks: { test: "npm run unit" },
        limits: { ...config.limits, maxParallel: 5 },
      }),
    );
    expect(daemon.registry.config(project.id)?.limits.maxParallel).toBe(3);
    expect(daemon.registry.config(project.id)?.checks).toEqual({ test: "npm run unit" });
    // A broken file keeps the settings (a damaged file never drops a limit); identity from the registry.
    writeFileSync(path, "{ not json");
    expect(daemon.registry.config(project.id)).toMatchObject({
      id: project.id,
      checks: {},
      limits: { maxParallel: 3 },
    });
    writeFileSync(path, good);
    expect(daemon.registry.config(project.id)?.limits.maxParallel).toBe(3);
  });

  it("seeds the settings from the files exactly once", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    const repo = await h.repo("old");
    const { project } = (await (
      await h.api(daemon, "/api/projects", { body: { path: repo } })
    ).json()) as RegisterProjectResult;
    expect(daemon.registry.settings(project.id)?.mode).toBe("copilot");
    expect(
      [...daemon.registry.runtime(project.id).store.since(0)].filter(
        (e) => e.type === "settings.changed",
      ),
    ).toHaveLength(1);
    // Asking again never seeds twice.
    daemon.registry.settings(project.id);
    daemon.registry.config(project.id);
    expect(
      [...daemon.registry.runtime(project.id).store.since(0)].filter(
        (e) => e.type === "settings.changed",
      ),
    ).toHaveLength(1);
  });

  it("returns the same project when the same folder registers again", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("app");
    const first = (await (
      await h.api(daemon, "/api/projects", { body: { path: repo } })
    ).json()) as RegisterProjectResult;
    const again = await h.api(daemon, "/api/projects", { body: { path: join(repo, ".") } });
    expect(again.status).toBe(200);
    expect(((await again.json()) as RegisterProjectResult).project.id).toBe(first.project.id);
  });

  it("gives two folders with the same name different ids (unlike jsm-hq)", async () => {
    const daemon = await h.daemon(h.home());
    const a = (await (
      await h.api(daemon, "/api/projects", { body: { path: await h.repo("shop") } })
    ).json()) as RegisterProjectResult;
    const b = (await (
      await h.api(daemon, "/api/projects", { body: { path: await h.repo("shop") } })
    ).json()) as RegisterProjectResult;
    expect(a.project.id).not.toBe(b.project.id);
  });

  it("registers a repo with no remote and leaves the provider unset (ADR 0005)", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("local-only");
    expect((await h.api(daemon, "/api/projects", { body: { path: repo } })).status).toBe(201);
    expect(readConfig(repo).provider).toBeUndefined();
  });

  it("refuses a folder that is not a git repository, with a fix", async () => {
    const daemon = await h.daemon(h.home());
    const response = await h.api(daemon, "/api/projects", {
      body: { path: daemon.globalDb.sqlite.name.replace(/[\\/][^\\/]+$/, "") },
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; fix?: string };
    expect(body.code).toBe("VALIDATION_FAILED");
    expect(body.fix).toMatch(/git init/);
  });

  it("refuses a relative path", async () => {
    const daemon = await h.daemon(h.home());
    const response = await h.api(daemon, "/api/projects", { body: { path: "shop" } });
    expect(response.status).toBe(400);
  });

  it("asks before registering a second folder with the same remote, then honours the choice", async () => {
    const daemon = await h.daemon(h.home());
    const remote = "git@github.com:kumar/shop.git";
    const first = (await (
      await h.api(daemon, "/api/projects", { body: { path: await h.repo("shop", remote) } })
    ).json()) as RegisterProjectResult;
    const clone = await h.repo("shop-copy", "https://github.com/kumar/shop");

    const conflict = await h.api(daemon, "/api/projects", { body: { path: clone } });
    expect(conflict.status).toBe(409);
    const body = (await conflict.json()) as RegisterProjectConflict;
    expect(body).toMatchObject({
      code: "PROJECT_REMOTE_EXISTS",
      existingId: first.project.id,
      options: ["open-existing", "create-new"],
    });

    const opened = await h.api(daemon, "/api/projects", {
      body: { path: clone, onRemoteExists: "open-existing" },
    });
    expect(((await opened.json()) as RegisterProjectResult).project.id).toBe(first.project.id);

    const created = await h.api(daemon, "/api/projects", {
      body: { path: clone, onRemoteExists: "create-new" },
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as RegisterProjectResult).project.id).not.toBe(first.project.id);
  });

  it("asks when a second clone carries the committed project.json, and can mint a new id", async () => {
    const daemon = await h.daemon(h.home());
    const original = await h.repo("shop");
    const first = (await (
      await h.api(daemon, "/api/projects", { body: { path: original } })
    ).json()) as RegisterProjectResult;
    const clone = await h.repo("shop-clone");
    writeFileSync(join(clone, ".kdsah-hq.tmp"), "");
    const { mkdirSync, copyFileSync } = await import("node:fs");
    mkdirSync(join(clone, ".kdsah-hq"));
    copyFileSync(
      join(original, ".kdsah-hq", "project.json"),
      join(clone, ".kdsah-hq", "project.json"),
    );

    expect((await h.api(daemon, "/api/projects", { body: { path: clone } })).status).toBe(409);
    const created = (await (
      await h.api(daemon, "/api/projects", { body: { path: clone, onRemoteExists: "create-new" } })
    ).json()) as RegisterProjectResult;
    expect(created.project.id).not.toBe(first.project.id);
    expect(readConfig(clone).id).toBe(created.project.id);
  });

  it("registers a committed project.json this machine has never seen under its own id", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("cloned");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(repo, ".kdsah-hq"));
    writeFileSync(
      join(repo, ".kdsah-hq", "project.json"),
      JSON.stringify({ version: 1, id: "cloned-abc123", name: "Cloned", defaultBranch: "main" }),
    );
    const response = await h.api(daemon, "/api/projects", { body: { path: repo } });
    expect(response.status).toBe(201);
    expect(((await response.json()) as RegisterProjectResult).project.id).toBe("cloned-abc123");
  });
});

describe("pause, resume and snapshot", () => {
  it("pause and resume record one event each and are no-ops when repeated", async () => {
    const daemon = await h.daemon(h.home());
    const { project } = (await (
      await h.api(daemon, "/api/projects", { body: { path: await h.repo("p") } })
    ).json()) as RegisterProjectResult;
    for (let i = 0; i < 2; i += 1) {
      const paused = (await (
        await h.api(daemon, `/api/projects/${project.id}/pause`, { method: "POST" })
      ).json()) as ProjectSummary;
      expect(paused.status).toBe("paused");
    }
    // The snapshot carries the status and why (ADR 0049), for the HUD and the Lobby.
    const snapshot = (await (
      await h.api(daemon, `/api/projects/${project.id}/snapshot`)
    ).json()) as ProjectSnapshot;
    expect(snapshot.projectStatus).toMatchObject({ status: "paused", reason: "user" });
    await h.api(daemon, `/api/projects/${project.id}/resume`, { method: "POST" });
    await h.api(daemon, `/api/projects/${project.id}/resume`, { method: "POST" });
    const types = [...daemon.registry.runtime(project.id).store.since(0)].map((e) => e.type);
    expect(types).toEqual([
      "project.created",
      "settings.changed",
      "project.paused",
      "project.resumed",
    ]);
  });

  it("answers 404 for an unknown project", async () => {
    const daemon = await h.daemon(h.home());
    const response = await h.api(daemon, "/api/projects/nope-000000/pause", { method: "POST" });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("serves a snapshot of the projections, without agent token hashes, that survives a restart", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    const { project } = (await (
      await h.api(daemon, "/api/projects", { body: { path: await h.repo("snap") } })
    ).json()) as RegisterProjectResult;
    daemon.registry.runtime(project.id).store.appendMany(
      [
        {
          type: "agent.hired",
          agentId: "meera" as never,
          name: "Meera",
          role: "frontend-dev",
          cli: "claude-code",
          sandboxMode: "lite",
          tokenHash: "a".repeat(64),
        },
        {
          type: "task.created",
          taskId: "M1-T01" as never,
          milestoneId: "M1" as never,
          title: "Add greeting file",
          body: "Add src/hello.txt so the skeleton has one file.",
          role: "frontend-dev",
          files: ["src/hello.txt"],
          needs: [],
          size: "S",
          acceptance: ["File exists"],
          shared: [],
        },
      ],
      { actor: "hq" },
    );
    const snapshot = (await (
      await h.api(daemon, `/api/projects/${project.id}/snapshot`)
    ).json()) as ProjectSnapshot;
    expect(snapshot.lastEventId).toBe(4);
    expect(Object.keys(snapshot.tasks)).toEqual(["M1-T01"]);
    expect(snapshot.agents.meera).toMatchObject({ status: "provisioning" });
    expect(JSON.stringify(snapshot)).not.toContain("tokenHash");

    await daemon.stop();
    const again = await h.daemon(home);
    const after = (await (
      await h.api(again, `/api/projects/${project.id}/snapshot`)
    ).json()) as ProjectSnapshot;
    expect(after).toEqual(snapshot);
  });
});

describe("review of PR #8: one folder, one project", () => {
  it("keeps the same project when project.json disappears (git clean) and restores the file", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("cleaned");
    const first = (await (
      await h.api(daemon, "/api/projects", { body: { path: repo } })
    ).json()) as RegisterProjectResult;
    const { rmSync } = await import("node:fs");
    rmSync(join(repo, ".kdsah-hq"), { recursive: true, force: true });
    const again = (await (
      await h.api(daemon, "/api/projects", { body: { path: repo } })
    ).json()) as RegisterProjectResult;
    expect(again).toEqual({ project: first.project, created: false });
    expect(readConfig(repo).id).toBe(first.project.id);
    expect(daemon.registry.list()).toHaveLength(1);
  });

  it("creates exactly one project when the same folder is registered twice at once", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("double-click");
    const results = await Promise.all([
      h.api(daemon, "/api/projects", { body: { path: repo } }),
      h.api(daemon, "/api/projects", { body: { path: repo } }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(daemon.registry.list()).toHaveLength(1);
    expect(readConfig(repo).id).toBe(daemon.registry.list()[0]?.id);
  });

  it("does not rewrite a committed project.json it registers as-is", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("committed");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(repo, ".kdsah-hq"));
    const text =
      '{\n    "version": 1, "name": "Committed",\n    "id": "committed-abc123", "defaultBranch": "main"\n}\n';
    writeFileSync(join(repo, ".kdsah-hq", "project.json"), text);
    expect((await h.api(daemon, "/api/projects", { body: { path: repo } })).status).toBe(201);
    expect(readFileSync(join(repo, ".kdsah-hq", "project.json"), "utf8")).toBe(text);
  });

  it("lists projects by priority, then age", async () => {
    const daemon = await h.daemon(h.home());
    for (const name of ["a", "b"])
      await h.api(daemon, "/api/projects", { body: { path: await h.repo(name) } });
    const [first, second] = daemon.registry.list();
    daemon.globalDb.sqlite
      .prepare("UPDATE projects SET priority = 10 WHERE id = ?")
      .run(second?.id);
    const listed = (await (await h.api(daemon, "/api/projects")).json()) as ProjectSummary[];
    expect(listed.map((p) => p.id)).toEqual([second?.id, first?.id]);
  });

  it("refuses a second row for the same folder at the database level too", async () => {
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("unique");
    await h.api(daemon, "/api/projects", { body: { path: repo } });
    const root = daemon.registry.list()[0]?.repoRoot;
    expect(() =>
      daemon.globalDb.sqlite
        .prepare(
          "INSERT INTO projects (id, name, repo_root, created_at) VALUES ('dup-abcdef', 'Dup', ?, 'now')",
        )
        .run(root),
    ).toThrow(/UNIQUE/);
  });

  it("explains a folder that does not exist instead of suggesting git init", async () => {
    const daemon = await h.daemon(h.home());
    const missing = join(daemon.globalDb.sqlite.name, "..", "no-such-folder");
    const body = (await (
      await h.api(daemon, "/api/projects", { body: { path: missing } })
    ).json()) as {
      message: string;
      fix?: string;
    };
    expect(body.message).toMatch(/does not exist/);
    expect(body.fix).not.toMatch(/git init/);
  });
});
