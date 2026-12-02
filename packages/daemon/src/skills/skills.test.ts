import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@kdsah-hq/adapters-git";
import { cloneRemote, commitFile, createBareRemote } from "@kdsah-hq/adapters-git/testing";
import { parseSkillsLock, type StackEntry } from "@kdsah-hq/shared";
import { loadShippedRegistry } from "@kdsah-hq/skills";
import { cachedSkillDir, fetchSkill, verifiedSkill } from "./cache.js";
import { createSkillContext } from "./context.js";
import { deliverSkills } from "./deliver.js";
import { hashSkillFiles, listScripts, readSkillFolder } from "./folder.js";
import { installSkill, previewSkill, trustOf } from "./install.js";
import { readStackManifest } from "./manifest.js";
import { readProjectSkills, readSkillsLock } from "./project.js";

/** P2-03: skill delivery (§1.10, §1.10.1, ADR 0028). */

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

/** A third-party source repository with one skill; returns its folder and commit. */
const sourceRepo = async (files: Record<string, string>) => {
  const dir = temp();
  const bare = await createBareRemote({ dir });
  const repo = await cloneRemote(bare, join(dir, "vendor"));
  for (const [path, text] of Object.entries(files)) await commitFile(repo, path, text);
  const sha = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  return { repo, sha };
};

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
    expect(readStackManifest(berry, []).manifest.packages.express).toEqual({ locked: "5.0.1" });
    const broken = temp();
    write(broken, "package.json", "{ nope");
    expect(readStackManifest(broken, []).warnings[0]).toMatch(/package\.json could not be read/u);
  });
});

describe("skill folders (ADR 0028 §4)", () => {
  it("hash the same way on every OS and list scripts", () => {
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
    // Order-independent; any content change changes it.
    const again = hashSkillFiles([...files].reverse());
    expect(again).toBe(hashSkillFiles(files));
    write(root, "reference.md", "changed");
    expect(hashSkillFiles(readSkillFolder(root))).not.toBe(again);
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
  it("fetches a skill at a commit, finds its folder and verifies it against the lock", async () => {
    const { repo, sha } = await sourceRepo({
      "skills/pdf-tools/SKILL.md": skillMd("pdf-tools"),
      "skills/pdf-tools/scripts/fill.py": "print(1)",
      "README.md": "vendor",
    });
    const cacheDir = temp();
    const options = { cacheDir, gitUrl: () => repo };
    const pin = { source: "vendor/skills", skill: "pdf-tools", ref: sha };
    const dir = await fetchSkill(pin, options);
    expect(dir).toBe(cachedSkillDir(cacheDir, pin));
    expect(existsSync(join(dir, "scripts", "fill.py"))).toBe(true);
    expect(existsSync(join(dir, "README.md"))).toBe(false);
    const hash = hashSkillFiles(readSkillFolder(dir));
    const entry = { ...pin, hash, trust: "community" as const, scripts: [] };
    expect((await verifiedSkill(entry, options)).dir).toBe(dir);
    // A tampered cache copy is fetched again.
    writeFileSync(join(dir, "SKILL.md"), "tampered");
    expect(
      readFileSync(join((await verifiedSkill(entry, options)).dir, "SKILL.md"), "utf8"),
    ).toContain("pdf-tools");
    // A lock hash that never matches is refused.
    await expect(verifiedSkill({ ...entry, hash: "0".repeat(64) }, options)).rejects.toThrow(
      /does not match its hash/u,
    );
  });

  it("finds a skill by its SKILL.md name anywhere in the repository; a missing one is plain", async () => {
    const { repo, sha } = await sourceRepo({ "packs/docs/writer/SKILL.md": skillMd("doc-writer") });
    const options = { cacheDir: temp(), gitUrl: () => repo };
    expect(
      existsSync(
        join(
          await fetchSkill({ source: "a/b", skill: "doc-writer", ref: sha }, options),
          "SKILL.md",
        ),
      ),
    ).toBe(true);
    await expect(fetchSkill({ source: "a/b", skill: "nope", ref: sha }, options)).rejects.toThrow(
      /has no skill nope/u,
    );
    await expect(fetchSkill({ source: "a/b", skill: "x", ref: "main" }, options)).rejects.toThrow(
      /full commit SHA/u,
    );
  });

  it("previews tier, scripts and an update's diff, then writes the lock", async () => {
    const { repo, sha } = await sourceRepo({ "skills/pdf-tools/SKILL.md": skillMd("pdf-tools") });
    const project = temp();
    const options = { cacheDir: temp(), gitUrl: () => repo };
    const first = await previewSkill(
      project,
      { source: "vendor/skills", skill: "pdf-tools", ref: sha, scope: { roles: ["backend-dev"] } },
      options,
    );
    expect(first).toMatchObject({
      files: ["SKILL.md"],
      scripts: [],
      entry: { trust: "community", scope: { roles: ["backend-dev"] } },
    });
    expect(first.diff).toBeUndefined();
    installSkill(project, first);
    await commitFile(repo, "skills/pdf-tools/scripts/run.sh", "echo run");
    const next = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
    const update = await previewSkill(
      project,
      { source: "vendor/skills", skill: "pdf-tools", ref: next },
      options,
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
    return cloneRemote(bare, join(dir, "ws"));
  };
  const folder = (name: string, text = skillMd(name)) => {
    const dir = join(temp(), name);
    write(dir, "SKILL.md", text);
    return dir;
  };

  it("copies skills, appends addenda, removes its stale copies and never touches the repo's own", async () => {
    const ws = await workspace();
    await commitFile(ws, ".claude/skills/team-style/SKILL.md", skillMd("team-style"));
    write(ws, ".claude/skills/hand-made/SKILL.md", skillMd("hand-made"));
    const first = await deliverSkills({
      workspace: ws,
      skillsDir: ".claude/skills",
      skills: [
        { name: "hq-protocol", dir: folder("hq-protocol") },
        { name: "old-one", dir: folder("old-one") },
        { name: "team-style", dir: folder("team-style", "HQ's version") },
        { name: "hand-made", dir: folder("hand-made", "HQ's version") },
        {
          name: "lead-planning",
          dir: folder("lead-planning"),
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
      skills: [{ name: "hq-protocol", dir: folder("hq-protocol") }],
    });
    expect(second.paths).toEqual([".claude/skills/hq-protocol/"]);
    expect(existsSync(join(ws, ".claude/skills/old-one"))).toBe(false);
    expect(existsSync(join(ws, ".claude/skills/team-style"))).toBe(true);
    expect(existsSync(join(ws, ".claude/skills/hand-made"))).toBe(true);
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
});
