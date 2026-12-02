import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  allCoreSkills,
  coreSkillDirs,
  coreSkillsFor,
  loadCoreSkill,
  loadRole,
  loadRegistryDir,
  loadRoles,
  loadShippedRegistry,
  V1_ROLES,
} from "./index.js";

/** P2-02: the seven role files and every core skill (§1.10, §1.10.1, §2.7). */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A skills root holding one core skill, demo-skill, with `text` as its SKILL.md. */
const fixture = (text: string): string => {
  const root = mkdtempSync(join(tmpdir(), "kdsah-skills-"));
  dirs.push(root);
  mkdirSync(join(root, "core", "demo-skill"), { recursive: true });
  writeFileSync(join(root, "core", "demo-skill", "SKILL.md"), text);
  return root;
};

const GOOD = [
  "---",
  "name: demo-skill",
  "description: Use when testing the loader with a fixture skill.",
  "---",
  "",
  "# Demo",
  "",
  "## Hard rules",
  "",
  "- one",
  "",
  "## Procedure",
  "",
  "1. two",
  "",
  "## Template",
  "",
  "three",
  "",
  "## Expected HQ rejections",
  "",
  "- four",
  "",
].join("\n");

describe("role files", () => {
  it("ship all seven v1 roles, each valid and named after its file", () => {
    expect(loadRoles().map((r) => r.id)).toEqual([...V1_ROLES]);
  });

  it("match the §1.10 table: type, model tier, who writes and who can block", () => {
    const table = Object.fromEntries(
      loadRoles().map((r) => [
        r.id,
        {
          type: r.type,
          tier: r.model_tier,
          writes: r.permissions.write.length > 0,
          blocks: r.gate?.can_block === true,
        },
      ]),
    );
    expect(table).toEqual({
      lead: { type: "always-on", tier: "large", writes: false, blocks: false },
      pm: { type: "on-demand", tier: "large", writes: false, blocks: false },
      "frontend-dev": { type: "always-on", tier: "medium", writes: true, blocks: false },
      "backend-dev": { type: "always-on", tier: "medium", writes: true, blocks: false },
      qa: { type: "gate", tier: "medium", writes: true, blocks: true },
      "security-engineer": { type: "gate", tier: "large", writes: false, blocks: true },
      reviewer: { type: "gate", tier: "medium", writes: false, blocks: true },
    });
    // QA writes tests only; Security blocks on critical and high (§1.10 example).
    expect(loadRole("qa").permissions.write.every((p) => /test|spec|e2e/u.test(p))).toBe(true);
    expect(loadRole("security-engineer").gate?.block_on).toEqual(["critical", "high"]);
  });

  it("make the lead a senior expert of any domain who respects a given design (the user, 2026-12-03)", () => {
    const lead = loadRole("lead");
    const text = [lead.mission, ...lead.checklist].join("\n");
    expect(text).toMatch(/expert/u);
    expect(text).toMatch(/HLD\/LLD|HLD \+ LLD/u);
    expect(text).toMatch(/never re-design/iu);
  });
});

describe("core skills", () => {
  it("are exactly the §1.10.1 set, each in the §2.7 shape with matching frontmatter", () => {
    expect(coreSkillDirs()).toEqual([...allCoreSkills()].sort());
    for (const name of allCoreSkills()) {
      const skill = loadCoreSkill(name);
      expect(skill.description.length, name).toBeGreaterThan(20);
    }
    expect(allCoreSkills()).toHaveLength(13);
  });

  it("give every role hq-protocol and git-workflow, then its own, within the ~12-skill budget", () => {
    for (const role of V1_ROLES) {
      const skills = coreSkillsFor(role);
      expect(skills.slice(0, 2), role).toEqual(["hq-protocol", "git-workflow"]);
      expect(skills.length, role).toBeLessThanOrEqual(12);
    }
    expect(coreSkillsFor("lead")).toContain("lead-prd-analysis");
    expect(coreSkillsFor("qa")).toEqual(["hq-protocol", "git-workflow", "qa-gate"]);
  });

  it("let the lead classify any input depth and never re-design a given design", () => {
    const body = loadCoreSkill("lead-prd-analysis").body;
    for (const kind of [/PRD only/u, /PRD \+ HLD/u, /Full HLD \+ LLD/u]) expect(body).toMatch(kind);
    expect(body).toMatch(/source of truth/u);
    expect(body).toMatch(/Never re-design/u);
    expect(loadCoreSkill("lead-planning").body).toMatch(/`implements`/u);
  });

  it("tell agents the PR title HQ links to its task (review of P2-02)", () => {
    // reconcile-prs.ts finds the task in a title starting `[M2-T07]` (§1.11).
    const body = loadCoreSkill("git-workflow").body;
    expect(body).toMatch(/\[<task-id>\] <task title>/u);
    expect(body).toMatch(/PR title: `\[M2-T07\] /u);
    expect(body).not.toMatch(/`<task-id>: <task title>`/u);
  });

  it("explain a missing skill or a broken one in plain words", () => {
    expect(() => loadCoreSkill("no-such-skill")).toThrow(/no core skill/u);
    expect(() => loadCoreSkill("../roles")).toThrow(/not a skill name/u);
    expect(loadCoreSkill("demo-skill", fixture(GOOD)).name).toBe("demo-skill");
    // Windows line endings and a byte-order mark are fine.
    const windows = `\uFEFF${GOOD.replaceAll("\n", "\r\n")}`;
    expect(loadCoreSkill("demo-skill", fixture(windows)).name).toBe("demo-skill");
    expect(() => loadCoreSkill("demo-skill", fixture("# no frontmatter\n"))).toThrow(
      /no frontmatter/u,
    );
    const renamed = GOOD.replace("name: demo-skill", "name: other-skill");
    expect(() => loadCoreSkill("demo-skill", fixture(renamed))).toThrow(/is named other-skill/u);
    const vague = GOOD.replace(
      "description: Use when testing the loader with a fixture skill.",
      "description: short",
    );
    expect(() => loadCoreSkill("demo-skill", fixture(vague))).toThrow(/invalid frontmatter/u);
    const noProcedure = GOOD.replace("## Procedure", "## Steps");
    expect(() => loadCoreSkill("demo-skill", fixture(noProcedure))).toThrow(/lacks/u);
    // A heading inside a code block is not the skill's own section.
    const fenced = GOOD.replace("## Procedure\n\n1. two\n", "```markdown\n## Procedure\n```\n");
    expect(() => loadCoreSkill("demo-skill", fixture(fenced))).toThrow(/lacks/u);
  });
});

/** Every non-test TypeScript source of HQ's other packages, concatenated (what agents can be told). */
const hqSources = (): string => {
  const packages = join(import.meta.dirname, "..", "..");
  const texts: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["node_modules", "dist", "testing"].includes(entry.name)) walk(path);
      } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        texts.push(readFileSync(path, "utf8"));
      }
    }
  };
  for (const pkg of readdirSync(packages)) {
    if (pkg === "skills") continue;
    const src = join(packages, pkg, "src");
    try {
      walk(src);
    } catch {
      // a folder without src
    }
  }
  return texts.join("\n");
};

describe("expected HQ rejections (review of P2-02)", () => {
  it("quote only sentences HQ really emits", () => {
    const source = hqSources();
    let checked = 0;
    for (const name of allCoreSkills()) {
      const body = loadCoreSkill(name).body;
      const section = body.slice(body.indexOf("## Expected HQ rejections"));
      // A bullet may wrap: indented continuation lines belong to the bullet above.
      const bullets = section.split("\n").reduce<string[]>((acc, l) => {
        const last = acc.at(-1);
        if (/^\s+\S/u.test(l) && last !== undefined) acc[acc.length - 1] = `${last} ${l.trim()}`;
        else acc.push(l);
        return acc;
      }, []);
      for (const line of bullets.filter((l) => l.startsWith('- "'))) {
        const arrow = line.indexOf("→");
        const end = line.lastIndexOf('"', arrow < 0 ? undefined : arrow);
        const quoted = line.slice(3, end);
        // The literal pieces between placeholders (…) and inner quotes; short glue is not checked.
        for (const raw of quoted.split(/…|"/u)) {
          const piece = raw.trim().replace(/^[(:;,. /]+|[(:;,. /]+$/gu, "");
          if (piece.length < 12) continue;
          checked += 1;
          expect(source.includes(piece), `${name}: "${piece}"`).toBe(true);
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe("stack registry (P2-03, §1.10)", () => {
  it("ships valid entries named after their ids, each detectable", () => {
    const entries = loadShippedRegistry();
    expect(entries.length).toBeGreaterThanOrEqual(10);
    for (const entry of entries) {
      expect(entry.detect.files.length + entry.detect.packages.length).toBeGreaterThan(0);
    }
    expect(entries.map((e) => e.id)).toContain("nextjs");
  });

  it("refuses an entry whose file name is not its id", () => {
    const root = mkdtempSync(join(tmpdir(), "kdsah-registry-"));
    try {
      writeFileSync(
        join(root, "wrong.yaml"),
        "version: 1\nid: right\nlabel: Right\ndetect: { packages: [right] }\n",
      );
      expect(() => loadRegistryDir(root, "registry")).toThrow(/says its id is right/u);
      expect(loadRegistryDir(join(root, "missing"), "registry")).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
