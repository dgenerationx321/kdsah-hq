import { describe, expect, it } from "vitest";
import type { LockedSkill } from "@kdsah-hq/shared";
import { diffSkillFiles } from "./diff.js";
import { resolveSkills, type SkillInput } from "./resolve.js";

/** P2-03: skill layers and precedence (§1.10, §1.10.1, ADR 0028), pure. */

const locked = (skill: string, over: Partial<LockedSkill> = {}): LockedSkill => ({
  source: "vendor/skills",
  skill,
  ref: "a".repeat(40),
  hash: "b".repeat(64),
  trust: "community",
  scripts: [],
  ...over,
});

const CORE = new Set([
  "hq-protocol",
  "git-workflow",
  "dev-task-workflow",
  "handoff-writing",
  "lead-planning",
]);

const input = (over: Partial<SkillInput> = {}): SkillInput => ({
  agent: { id: "ravi", role: "backend-dev" },
  core: { base: ["hq-protocol", "git-workflow"], role: ["dev-task-workflow", "handoff-writing"] },
  coreNames: CORE,
  roleSkills: [],
  stacks: [],
  stackSkills: [],
  locked: [],
  project: [],
  ...over,
});

const names = (i: SkillInput) => resolveSkills(i).skills.map((s) => `${s.layer}:${s.name}`);

describe("resolveSkills", () => {
  it("starts with the base, then the role's core skills", () => {
    expect(names(input())).toEqual([
      "base:hq-protocol",
      "base:git-workflow",
      "role:dev-task-workflow",
      "role:handoff-writing",
    ]);
  });

  it("delivers locked skills by scope: role, agent and detected stack", () => {
    const skills = [
      locked("api-style"),
      locked("ui-kit", { scope: { roles: ["frontend-dev"] } }),
      locked("ravi-notes", { scope: { agents: ["ravi"] } }),
      locked("next-guide", { scope: { stacks: ["nextjs"] } }),
      locked("prisma-guide", { source: "prisma/skills" }),
    ];
    const registry = [{ stack: "prisma", source: "Prisma/skills", skill: "prisma-guide" }];
    const without = names(input({ locked: skills, stackSkills: registry }));
    expect(without).toContain("custom:api-style");
    expect(without).toContain("custom:ravi-notes");
    // A registry entry's skill goes only where its stack is detected — never to everyone.
    expect(without.some((n) => n.endsWith("prisma-guide"))).toBe(false);
    expect(without).not.toContain("custom:ui-kit");
    expect(without.some((n) => n.endsWith("next-guide"))).toBe(false);
    const withStacks = names(
      input({
        locked: skills,
        stacks: ["nextjs", "prisma"],
        stackSkills: registry,
      }),
    );
    expect(withStacks).toContain("stack:next-guide");
    expect(withStacks).toContain("stack:prisma-guide");
  });

  it("turns a project skill named after a core skill into its addendum, never for hq-protocol", () => {
    const result = resolveSkills(
      input({
        project: [
          { name: "dev-task-workflow" },
          { name: "hq-protocol" },
          { name: "lead-planning" },
          { name: "our-api" },
        ],
      }),
    );
    expect(result.skills.find((s) => s.name === "dev-task-workflow")?.addendum).toBe(
      "dev-task-workflow",
    );
    expect(result.skills.find((s) => s.name === "hq-protocol")?.addendum).toBeUndefined();
    expect(result.skills.map((s) => s.name)).toContain("our-api");
    expect(result.skills.map((s) => s.name)).not.toContain("lead-planning");
    const said = result.warnings.join(" | ");
    expect(said).toMatch(/cannot be changed/u);
    expect(said).toMatch(/lead-planning amends a core skill this role does not get/u);
  });

  it("never lets a third-party skill replace a core skill or another skill's name (any case)", () => {
    const result = resolveSkills(
      input({
        locked: [locked("hq-protocol"), locked("dup"), locked("Dup", { source: "x/y" })],
      }),
    );
    expect(result.skills.filter((s) => s.name === "hq-protocol")).toHaveLength(1);
    expect(result.skills.find((s) => s.name === "hq-protocol")?.origin.kind).toBe("core");
    expect(result.skills.filter((s) => s.name === "dup")).toHaveLength(1);
    expect(result.warnings).toHaveLength(2);
  });

  it("delivers a role file's skill only when locked at the same commit", () => {
    const pin = { source: "vendor/skills", skill: "sec-scan", ref: "a".repeat(40) };
    expect(names(input({ roleSkills: [pin] }))).not.toContain("role:sec-scan");
    expect(names(input({ roleSkills: [pin], locked: [locked("sec-scan")] }))).toContain(
      "role:sec-scan",
    );
    const moved = resolveSkills(
      input({ roleSkills: [pin], locked: [locked("sec-scan", { ref: "c".repeat(40) })] }),
    );
    expect(moved.skills.map((s) => s.name)).not.toContain("sec-scan");
    expect(moved.warnings.join("\n")).toMatch(/pinned to a+ but locked at c+/u);
  });

  it("over the cap drops stack, then custom skills; never base or role", () => {
    const result = resolveSkills(
      input({
        max: 6,
        project: [{ name: "p1" }, { name: "p2" }],
        locked: [
          locked("s1", { scope: { stacks: ["go"] } }),
          locked("s2", { scope: { stacks: ["go"] } }),
        ],
        stacks: ["go"],
      }),
    );
    expect(result.skills.map((s) => s.name)).toEqual([
      "hq-protocol",
      "git-workflow",
      "dev-task-workflow",
      "handoff-writing",
      "p1",
      "p2",
    ]);
    expect(result.warnings.filter((w) => w.includes("at most 6"))).toHaveLength(2);
    expect(names(input({ max: 2 }))).toHaveLength(4);
  });
});

describe("diffSkillFiles", () => {
  it("lists added, removed and changed files with a line diff", () => {
    const diff = diffSkillFiles(
      { "SKILL.md": "a\nb\nc", "old.sh": "x", "img.png": { sha256: "1" } },
      { "SKILL.md": "a\nB\nc", "new.sh": "y", "img.png": { sha256: "2" } },
    );
    expect(diff.added).toEqual(["new.sh"]);
    expect(diff.removed).toEqual(["old.sh"]);
    expect(diff.changed).toEqual([
      { path: "SKILL.md", diff: " a\n-b\n+B\n c" },
      { path: "img.png", diff: "(binary file changed)" },
    ]);
    expect(diffSkillFiles({ a: "same" }, { a: "same" }).changed).toEqual([]);
  });
});
