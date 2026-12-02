import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@kdsah-hq/adapters-git";
import { cloneRemote, commitFile, createBareRemote } from "@kdsah-hq/adapters-git/testing";
import { parseSkillsLock, type LockedSkill, type StackEntry } from "@kdsah-hq/shared";
import { loadShippedRegistry } from "@kdsah-hq/skills";
import { cachedSkillDir, createSkillCache } from "./cache.js";
import { createSkillContext, type Deliverable } from "./context.js";
import { deliverSkills, manifestPaths } from "./deliver.js";
import { assertNoCollisions, hashSkillFiles, listScripts, readSkillFolder } from "./folder.js";
import { installSkill, previewSkill, trustOf } from "./install.js";
import { readStackManifest } from "./manifest.js";
import {
  readKnowledge,
  readProjectRegistry,
  readProjectSkills,
  readSkillsLock,
} from "./project.js";

/** P2-03: skill delivery (§1.10, §1.10.1, ADR 0028), including the review's hostile cases. */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-skills-"));
  dirs.push(dir);
  return dir;
};

const write = (root: string, path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const skillMd = (name: string, extra = ""): string =>
  `---\nname: ${name}\ndescription: Use this skill when the task needs ${name} in this project.\n${extra}---\n\n# ${name}\n\nDo it well.\n`;

const git = (cwd: string, args: string[]) => runGit(args, { cwd });

const head = async (repo: string): Promise<string> =>
  (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();

/** A third-party source repository; returns its folder and head commit. */
const sourceRepo = async (files: Record<string, string>) => {
  const dir = temp();
  const bare = await createBareRemote({ dir });
  const repo = await cloneRemote(bare, join(dir, "vendor"));
  for (const [path, text] of Object.entries(files)) await commitFile(repo, path, text);
  return { repo, sha: await head(repo) };
};

/** Commits a symbolic link entry (mode 120000) without needing link permission on this machine. */
const commitLink = async (repo: string, path: string, target: string): Promise<string> => {
  const file = join(temp(), "target");
  writeFileSync(file, target);
  const blob = (await git(repo, ["hash-object", "-w", file])).stdout.trim();
  await git(repo, ["update-index", "--add", "--cacheinfo", `120000,${blob},${path}`]);
  await git(repo, [...IDENTITY, "commit", "--quiet", "-m", `link ${path}`]);
  return head(repo);
};

/** CI machines have no git identity of their own. */
const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

/** A commit whose skill folder holds one extra file under any tree name (git itself refuses some). */
const commitOddName = (repo: string, name: string): string => {
  const blob = (text: string): string => {
    const file = join(temp(), "blob");
    writeFileSync(file, text);
    return execFileSync("git", ["hash-object", "-w", file], { cwd: repo }).toString().trim();
  };
  const tree = (lines: string[]): string =>
    execFileSync("git", ["mktree"], { cwd: repo, input: `${lines.join("\n")}\n` })
      .toString()
      .trim();
  const skill = tree([
    `100644 blob ${blob(skillMd("evil"))}\tSKILL.md`,
    `100644 blob ${blob("pwned")}\t${name}`,
  ]);
  const root = tree([`040000 tree ${tree([`040000 tree ${skill}\tevil`])}\tskills`]);
  return execFileSync("git", [...IDENTITY, "commit-tree", root, "-m", "odd"], { cwd: repo })
    .toString()
    .trim();
};

const lockFor = (
  pin: { source: string; skill: string; ref: string },
  hash: string,
): LockedSkill => ({
  ...pin,
  hash,
  trust: "community",
  scripts: [],
});

describe("stack manifest (ADR 0028 §8)", () => {
  const entries = loadShippedRegistry();

  it("reads declared ranges and exact versions from every package file kind", () => {
    const root = temp();
    write(
      root,
      "package.json",
      JSON.stringify({ dependencies: { next: "^15.0.0" }, devDependencies: { vite: "^6.0.0" } }),
    );
    write(
      root,
      "pnpm-lock.yaml",
      "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      next:\n        specifier: ^15.0.0\n        version: 15.1.4(react@19.0.0)\n",
    );
    write(
      root,
      "composer.json",
      JSON.stringify({ require: { php: "^8.2", "laravel/framework": "^11.0" } }),
    );
    write(
      root,
      "composer.lock",
      JSON.stringify({ packages: [{ name: "laravel/framework", version: "v11.9.2" }] }),
    );
    write(root, "requirements.txt", "Django==5.1.2  # web\nfastapi>=0.110\n-r other.txt\n");
    write(
      root,
      "go.mod",
      "module x\n\nrequire (\n  github.com/gin-gonic/gin v1.10.0 // indirect\n)\nrequire golang.org/x/net v0.30.0\n",
    );
    write(root, "manage.py", "");
    const { manifest, warnings } = readStackManifest(root, entries);
    expect(warnings).toEqual([]);
    expect(manifest.packages.next).toEqual({ declared: "^15.0.0", locked: "15.1.4" });
    expect(manifest.packages.vite).toEqual({ declared: "^6.0.0" });
    expect(manifest.packages["laravel/framework"]).toEqual({
      declared: "^11.0",
      locked: "v11.9.2",
    });
    expect(manifest.packages.php).toBeUndefined();
    expect(manifest.packages.django).toEqual({ locked: "5.1.2" });
    expect(manifest.packages.fastapi).toEqual({ declared: ">=0.110" });
    expect(manifest.packages["github.com/gin-gonic/gin"]).toEqual({ locked: "v1.10.0" });
    expect(manifest.packages["golang.org/x/net"]).toEqual({ locked: "v0.30.0" });
    expect(manifest.files.has("go.mod")).toBe(true);
    expect(manifest.files.has("manage.py")).toBe(true);
  });

  it("reads package-lock.json and both yarn.lock formats; a broken file is a warning", () => {
    const npm = temp();
    write(
      npm,
      "package-lock.json",
      JSON.stringify({
        packages: {
          "": {},
          "node_modules/react": { version: "19.0.0" },
          "node_modules/a/node_modules/react": { version: "18.0.0" },
        },
      }),
    );
    expect(readStackManifest(npm, []).manifest.packages.react).toEqual({ locked: "19.0.0" });
    const classic = temp();
    write(
      classic,
      "yarn.lock",
      '# yarn lockfile v1\n\n"@nestjs/core@^10.0.0", "@nestjs/core@^10.1.0":\n  version "10.4.1"\n  resolved "x"\n',
    );
    expect(readStackManifest(classic, []).manifest.packages["@nestjs/core"]).toEqual({
      locked: "10.4.1",
    });
    const berry = temp();
    write(
      berry,
      "yarn.lock",
      '__metadata:\n  version: 8\n\n"express@npm:^5.0.0":\n  version: 5.0.1\n',
    );
    expect(readStackManifest(berry, []).manifest.packages).toEqual({
      express: { locked: "5.0.1" },
    });
    const broken = temp();
    write(broken, "package.json", "{ nope");
    expect(readStackManifest(broken, []).warnings[0]).toMatch(/package\.json could not be read/u);
  });

  it("picks the yarn.lock version package.json asks for, not the first one listed", () => {
    const root = temp();
    write(root, "package.json", JSON.stringify({ dependencies: { next: "^15.1.0" } }));
    write(
      root,
      "yarn.lock",
      '"next@^14.0.0":\n  version "14.2.3"\n\n"next@^15.1.0":\n  version "15.1.4"\n',
    );
    expect(readStackManifest(root, []).manifest.packages.next).toEqual({
      declared: "^15.1.0",
      locked: "15.1.4",
    });
  });
});

describe("skill folders (ADR 0028 §4)", () => {
  it("hash order-independently and list scripts", () => {
    const root = temp();
    write(root, "SKILL.md", skillMd("pdf-tools"));
    write(root, "scripts/fill.py", "print(1)");
    write(root, "bin/run", "#!/bin/sh\necho hi\n");
    write(root, "reference.md", "notes");
    const files = readSkillFolder(root);
    expect(files.map((f) => f.path)).toEqual([
      "SKILL.md",
      "bin/run",
      "reference.md",
      "scripts/fill.py",
    ]);
    expect(listScripts(files)).toEqual(["bin/run", "scripts/fill.py"]);
    const hash = hashSkillFiles(files);
    expect(hashSkillFiles([...files].reverse())).toBe(hash);
    write(root, "reference.md", "changed");
    expect(hashSkillFiles(readSkillFolder(root))).not.toBe(hash);
  });

  it("refuse symbolic links", () => {
    const root = temp();
    write(root, "SKILL.md", skillMd("x-skill"));
    try {
      symlinkSync(join(root, "SKILL.md"), join(root, "link.md"));
    } catch {
      return; // no symlink permission on this Windows account; covered on the other CI jobs
    }
    expect(() => readSkillFolder(root)).toThrow(/symbolic link/u);
  });
});

describe("third-party skills: cache, verify, install (§1.10 skill safety)", () => {
  it("fetches exactly the committed bytes, verifies against the lock and refetches a tampered copy", async () => {
    const { repo, sha } = await sourceRepo({
      "skills/pdf-tools/SKILL.md": skillMd("pdf-tools"),
      "skills/pdf-tools/scripts/fill.py": "print(1)",
      "README.md": "vendor",
    });
    const cacheDir = temp();
    const cache = createSkillCache({ cacheDir, gitUrl: () => repo });
    const pin = { source: "vendor/skills", skill: "pdf-tools", ref: sha };
    const files = await cache.fetch(pin);
    expect(files.map((f) => f.path)).toEqual(["SKILL.md", "scripts/fill.py"]);
    const dir = cachedSkillDir(cacheDir, pin);
    expect(existsSync(join(dir, "README.md"))).toBe(false);
    const entry = lockFor(pin, hashSkillFiles(files));
    expect((await cache.verified(entry)).map((f) => f.path)).toEqual([
      "SKILL.md",
      "scripts/fill.py",
    ]);
    writeFileSync(join(dir, "SKILL.md"), "tampered");
    const again = await cache.verified(entry);
    expect(again.find((f) => f.path === "SKILL.md")?.bytes.toString()).toContain("pdf-tools");
    expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("pdf-tools");
  });

  it("hashes the same whatever the user's line-ending settings (no checkout)", async () => {
    const { repo, sha } = await sourceRepo({ "skills/eol/SKILL.md": skillMd("eol") });
    await git(repo, ["config", "core.autocrlf", "true"]);
    const files = await createSkillCache({ cacheDir: temp(), gitUrl: () => repo }).fetch({
      source: "a/b",
      skill: "eol",
      ref: sha,
    });
    expect(files[0]?.bytes.toString()).toBe(skillMd("eol"));
  });

  it("refuses a lasting mismatch and does not retry it on every start", async () => {
    const { repo, sha } = await sourceRepo({ "skills/x/SKILL.md": skillMd("x") });
    let clock = 0;
    let fetches = 0;
    const cache = createSkillCache({
      cacheDir: temp(),
      gitUrl: () => {
        fetches += 1;
        return repo;
      },
      now: () => clock,
      retryAfterMs: 1_000,
    });
    const bad = lockFor({ source: "a/b", skill: "x", ref: sha }, "0".repeat(64));
    await expect(cache.verified(bad)).rejects.toThrow(/does not match its hash/u);
    await expect(cache.verified(bad)).rejects.toThrow(/does not match its hash/u);
    expect(fetches).toBe(1);
    clock = 2_000;
    await expect(cache.verified(bad)).rejects.toThrow(/does not match its hash/u);
    expect(fetches).toBe(2);
  });

  it("fetches a missing skill once even when two agents start together", async () => {
    const { repo, sha } = await sourceRepo({ "skills/x/SKILL.md": skillMd("x") });
    const cacheDir = temp();
    let fetches = 0;
    const cache = createSkillCache({
      cacheDir,
      gitUrl: () => {
        fetches += 1;
        return repo;
      },
    });
    const pin = { source: "a/b", skill: "x", ref: sha };
    const entry = lockFor(pin, hashSkillFiles(await cache.fetch(pin)));
    rmSync(cachedSkillDir(cacheDir, pin), { recursive: true, force: true });
    fetches = 0;
    const [a, b] = await Promise.all([cache.verified(entry), cache.verified(entry)]);
    expect(a.map((f) => f.path)).toEqual(["SKILL.md"]);
    expect(b.map((f) => f.path)).toEqual(["SKILL.md"]);
    expect(fetches).toBe(1); // the second waited and found the verified copy
  });

  it("finds a skill by its SKILL.md name; never follows a committed link", async () => {
    const { repo, sha } = await sourceRepo({ "packs/docs/writer/SKILL.md": skillMd("doc-writer") });
    const cache = createSkillCache({ cacheDir: temp(), gitUrl: () => repo });
    expect((await cache.fetch({ source: "a/b", skill: "doc-writer", ref: sha }))[0]?.path).toBe(
      "SKILL.md",
    );
    await expect(cache.fetch({ source: "a/b", skill: "nope", ref: sha })).rejects.toThrow(
      /has no skill nope/u,
    );
    await expect(cache.fetch({ source: "a/b", skill: "x", ref: "main" })).rejects.toThrow(
      /full commit SHA/u,
    );
    // A link to a folder outside the repository is a tree entry, never followed.
    const outside = temp();
    write(outside, "SKILL.md", skillMd("stolen"));
    const linked = await commitLink(repo, "skills/stolen", outside);
    await expect(cache.fetch({ source: "a/b", skill: "stolen", ref: linked })).rejects.toThrow(
      /has no skill stolen/u,
    );
    await commitFile(repo, "skills/mixed/SKILL.md", skillMd("mixed"));
    const mixed = await commitLink(repo, "skills/mixed/ref.md", join(outside, "SKILL.md"));
    await expect(cache.fetch({ source: "a/b", skill: "mixed", ref: mixed })).rejects.toThrow(
      /symbolic link/u,
    );
  });

  it("refuses tree names that would leave the folder on Windows (backslash, colon, devices)", async () => {
    const { repo } = await sourceRepo({ "README.md": "vendor" });
    const cacheDir = join(temp(), "cache");
    const cache = createSkillCache({ cacheDir, gitUrl: () => repo });
    for (const name of ["a\\..\\..\\..\\escaped.txt", "a:stream", "CON", "trailing."]) {
      const ref = commitOddName(repo, name);
      await expect(cache.fetch({ source: "a/b", skill: "evil", ref })).rejects.toThrow(
        /unsafe file name/u,
      );
    }
    expect(existsSync(join(dirname(cacheDir), "escaped.txt"))).toBe(false);
    expect(existsSync(join(cacheDir, "escaped.txt"))).toBe(false);
  });

  it("refuses files that are one on Windows and macOS (case, Unicode normalization)", async () => {
    const { repo } = await sourceRepo({ "README.md": "vendor" });
    const cache = createSkillCache({ cacheDir: temp(), gitUrl: () => repo });
    await expect(
      cache.fetch({ source: "a/b", skill: "evil", ref: commitOddName(repo, "skill.md") }),
    ).rejects.toThrow(/one on Windows and macOS/u);
    expect(() => {
      assertNoCollisions(["docs/café.md", "docs/café.md"]);
    }).toThrow(/one on Windows and macOS/u);
    expect(() => {
      assertNoCollisions(["Docs/a.md", "docs/b.md"]);
    }).toThrow(/one on Windows and macOS/u);
    expect(() => {
      assertNoCollisions(["docs/a.md", "docs/b.md", "..notes"]);
    }).not.toThrow();
  });

  it("previews tier, scripts and an update's diff, then writes the lock", async () => {
    const { repo, sha } = await sourceRepo({ "skills/pdf-tools/SKILL.md": skillMd("pdf-tools") });
    const project = temp();
    const cache = createSkillCache({ cacheDir: temp(), gitUrl: () => repo });
    const first = await previewSkill(
      project,
      { source: "vendor/skills", skill: "pdf-tools", ref: sha, scope: { roles: ["backend-dev"] } },
      { cache },
    );
    expect(first).toMatchObject({
      files: ["SKILL.md"],
      scripts: [],
      entry: { trust: "community", scope: { roles: ["backend-dev"] } },
    });
    expect(first.diff).toBeUndefined();
    installSkill(project, first);
    await commitFile(repo, "skills/pdf-tools/scripts/run.sh", "echo run");
    const next = await head(repo);
    const update = await previewSkill(
      project,
      { source: "vendor/skills", skill: "pdf-tools", ref: next },
      { cache },
    );
    expect(update.replaces?.ref).toBe(sha);
    expect(update.scripts).toEqual(["scripts/run.sh"]);
    expect(update.diff?.added).toEqual(["scripts/run.sh"]);
    installSkill(project, update);
    const lock = readSkillsLock(project).value;
    expect(lock).toHaveLength(1);
    expect(lock[0]?.ref).toBe(next);
    expect(
      parseSkillsLock(readFileSync(join(project, ".kdsah-hq", "skills-lock.json"), "utf8")).version,
    ).toBe(1);
  });

  it("calls a skill official only when a shipped registry entry lists it", () => {
    const shipped = [
      { id: "acme", skills: [{ source: "Acme/skills", skill: "acme-sdk" }] },
    ] as unknown as StackEntry[];
    expect(trustOf({ source: "acme/skills", skill: "acme-sdk" }, shipped)).toBe("official");
    expect(trustOf({ source: "someone/skills", skill: "acme-sdk" }, shipped)).toBe("community");
  });
});

describe("delivery into a workspace (§1.10.1, ADR 0028 §7)", () => {
  const workspace = async () => {
    const dir = temp();
    const bare = await createBareRemote({ dir });
    return { ws: await cloneRemote(bare, join(dir, "ws")), manifest: join(dir, "ws.skills.json") };
  };
  const skill = (name: string, text = skillMd(name)): Deliverable => ({
    name,
    files: [{ path: "SKILL.md", bytes: Buffer.from(text) }],
  });

  it("copies skills, appends addenda, removes its stale copies and never touches the repo's own", async () => {
    const { ws, manifest } = await workspace();
    await commitFile(ws, ".claude/skills/team-style/SKILL.md", skillMd("team-style"));
    write(ws, ".claude/skills/hand-made/SKILL.md", skillMd("hand-made"));
    const first = await deliverSkills({
      workspace: ws,
      skillsDir: ".claude/skills",
      manifestPath: manifest,
      skills: [
        skill("hq-protocol"),
        skill("old-one"),
        skill("team-style", "HQ's version"),
        skill("hand-made", "HQ's version"),
        {
          ...skill("lead-planning"),
          addendum: { from: ".kdsah-hq/skills/lead-planning", body: "Plan in Hindi too." },
        },
      ],
    });
    expect(first.paths).toEqual([
      ".claude/skills/hq-protocol/",
      ".claude/skills/old-one/",
      ".claude/skills/lead-planning/",
    ]);
    expect(first.warnings).toHaveLength(2);
    expect(readFileSync(join(ws, ".claude/skills/team-style/SKILL.md"), "utf8")).toContain(
      "team-style",
    );
    expect(readFileSync(join(ws, ".claude/skills/hand-made/SKILL.md"), "utf8")).toContain(
      "hand-made",
    );
    expect(readFileSync(join(ws, ".claude/skills/lead-planning/SKILL.md"), "utf8")).toMatch(
      /## Project addendum \(from \.kdsah-hq\/skills\/lead-planning\)\n\nPlan in Hindi too\./u,
    );
    const second = await deliverSkills({
      workspace: ws,
      skillsDir: ".claude/skills",
      manifestPath: manifest,
      skills: [skill("hq-protocol")],
    });
    expect(second.paths).toEqual([".claude/skills/hq-protocol/"]);
    expect(existsSync(join(ws, ".claude/skills/old-one"))).toBe(false);
    expect(existsSync(join(ws, ".claude/skills/team-style"))).toBe(true);
    expect(existsSync(join(ws, ".claude/skills/hand-made"))).toBe(true);
    expect(manifestPaths(manifest)).toEqual([".claude/skills/hq-protocol/"]);
  });

  it("ignores a hostile manifest: it can never point a removal outside the skills folder", async () => {
    const { ws, manifest } = await workspace();
    await commitFile(ws, "src/app.ts", "code");
    const victim = temp();
    write(victim, "keep.txt", "precious");
    for (const evil of [
      { skillsDir: ".claude/skills", names: [`../../../../../../../../${victim}`] },
      { skillsDir: ".", names: [".git", "src"] },
      { skillsDir: ".claude/skills", names: [".."] },
    ]) {
      writeFileSync(manifest, JSON.stringify(evil));
      await deliverSkills({
        workspace: ws,
        skillsDir: ".claude/skills",
        manifestPath: manifest,
        skills: [skill("hq-protocol")],
      });
    }
    expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("precious");
    expect(existsSync(join(ws, ".git"))).toBe(true);
    expect(existsSync(join(ws, "src", "app.ts"))).toBe(true);
    await expect(
      deliverSkills({ workspace: ws, skillsDir: "../../x", manifestPath: manifest, skills: [] }),
    ).rejects.toThrow();
  });

  it("never writes through a skills folder the repository made a link", async () => {
    const { ws, manifest } = await workspace();
    const outside = temp();
    // A junction needs no privilege on Windows; elsewhere "junction" is a plain directory link.
    symlinkSync(outside, join(ws, ".claude"), "junction");
    const result = await deliverSkills({
      workspace: ws,
      skillsDir: ".claude/skills",
      manifestPath: manifest,
      skills: [skill("hq-protocol")],
    });
    expect(result.paths).toEqual([]);
    expect(result.warnings.join(" ")).toMatch(/is a link or a file/u);
    expect(existsSync(join(outside, "skills"))).toBe(false);
  });

  it("replaces only folders it wrote under that exact name", async () => {
    const { ws, manifest } = await workspace();
    const deliver = (skills: Deliverable[]) =>
      deliverSkills({ workspace: ws, skillsDir: ".claude/skills", manifestPath: manifest, skills });
    await deliver([skill("Upper")]);
    const result = await deliver([skill("upper")]);
    // Its old folder is removed and the record names only the new one (exact names, as on Linux).
    expect(manifestPaths(manifest)).toEqual(result.paths);
    expect(result.paths).toEqual([".claude/skills/upper/"]);
    expect(readFileSync(join(ws, ".claude/skills/upper/SKILL.md"), "utf8")).toContain("upper");
  });

  it("treats a tracked folder as the repository's whatever its case", async () => {
    const { ws, manifest } = await workspace();
    const deliver = (skills: Deliverable[]) =>
      deliverSkills({ workspace: ws, skillsDir: ".claude/skills", manifestPath: manifest, skills });
    await deliver([skill("react")]);
    // Later the repository starts tracking the same folder under another case.
    rmSync(join(ws, ".claude/skills/react"), { recursive: true, force: true });
    await commitFile(ws, ".claude/skills/React/SKILL.md", "the team's own");
    expect((await deliver([skill("react")])).paths).toEqual([]);
    expect(readFileSync(join(ws, ".claude/skills/React/SKILL.md"), "utf8")).toBe("the team's own");
    await deliver([]);
    expect(readFileSync(join(ws, ".claude/skills/React/SKILL.md"), "utf8")).toBe("the team's own");
  });

  it("removes only the link when a folder it once wrote has become a link", async () => {
    const { ws, manifest } = await workspace();
    const deliver = (skills: Deliverable[]) =>
      deliverSkills({ workspace: ws, skillsDir: ".claude/skills", manifestPath: manifest, skills });
    await deliver([skill("x-skill")]);
    const outside = temp();
    write(outside, "keep.txt", "precious");
    rmSync(join(ws, ".claude/skills/x-skill"), { recursive: true, force: true });
    symlinkSync(outside, join(ws, ".claude/skills/x-skill"), "junction");
    await deliver([]);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("precious");
    expect(existsSync(join(ws, ".claude/skills/x-skill"))).toBe(false);
  });

  it("gives an agent its role's skills, the project's skills and its stack in context", async () => {
    const repo = temp();
    write(repo, "package.json", JSON.stringify({ dependencies: { next: "15.1.4" } }));
    write(repo, ".kdsah-hq/skills/our-api/SKILL.md", skillMd("our-api"));
    write(
      repo,
      ".kdsah-hq/skills/ui-only/SKILL.md",
      skillMd("ui-only", "scope:\n  roles: [frontend-dev]\n"),
    );
    write(repo, ".kdsah-hq/skills/dev-task-workflow/SKILL.md", skillMd("dev-task-workflow"));
    write(repo, ".kdsah-hq/skills/broken/SKILL.md", "no frontmatter");
    write(repo, "knowledge/architecture.md", "# Architecture\n\nA Next.js shop.");
    const context = createSkillContext({ cacheDir: temp() });
    const skills = await context.forAgent({
      repoRoot: repo,
      agent: { id: "ravi", role: "backend-dev" },
    });
    expect(skills.resolution.skills.map((s) => s.name)).toEqual([
      "hq-protocol",
      "git-workflow",
      "dev-task-workflow",
      "handoff-writing",
      "our-api",
    ]);
    expect(
      skills.deliverables.find((d) => d.name === "dev-task-workflow")?.addendum?.body,
    ).toContain("Do it well.");
    expect(skills.stacks.map((s) => s.id)).toContain("nextjs");
    expect(skills.role?.mission).toBeDefined();
    expect(skills.knowledge?.architecture).toContain("A Next.js shop.");
    expect(skills.warnings.join("\n")).toMatch(/broken was skipped/u);
    expect(readProjectSkills(repo).value.map((s) => s.name)).toEqual([
      "dev-task-workflow",
      "our-api",
      "ui-only",
    ]);
    expect(context.stacksOf(repo).stacks.find((s) => s.id === "nextjs")?.domains).toContain(
      "nextjs.org",
    );
  });

  it("survives a damaged repository: files where folders belong, a bad registry entry", async () => {
    const repo = temp();
    write(repo, ".kdsah-hq/skills", "a file, not a folder");
    write(repo, "knowledge/decisions", "a file, not a folder");
    write(
      repo,
      ".kdsah-hq/registry/good.yaml",
      "version: 1\nid: good\nlabel: Good\ndetect: { files: [good.txt] }\n",
    );
    write(repo, ".kdsah-hq/registry/bad.yaml", "version: 1\nid: [nope\n");
    write(repo, "good.txt", "");
    expect(readProjectSkills(repo).value).toEqual([]);
    expect(readKnowledge(repo)?.decisions).toEqual([]);
    const registry = readProjectRegistry(repo);
    expect(registry.value.map((e) => e.id)).toEqual(["good"]);
    expect(registry.warnings.join(" ")).toMatch(/bad\.yaml was not used/u);
    const skills = await createSkillContext({ cacheDir: temp() }).forAgent({
      repoRoot: repo,
      agent: { id: "ravi", role: "backend-dev" },
    });
    expect(skills.stacks.map((s) => s.id)).toContain("good");
    expect(skills.deliverables.map((d) => d.name)).toContain("hq-protocol");
  });
});
