import { describe, expect, it } from "vitest";
import {
  allCoreSkills,
  coreSkillDirs,
  coreSkillsFor,
  loadCoreSkill,
  loadRole,
  loadRoles,
  V1_ROLES,
} from "./index.js";

/** P2-02: the seven role files and every core skill (§1.10, §1.10.1, §2.7). */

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

  it("explain a missing skill or a broken one in plain words", () => {
    expect(() => loadCoreSkill("no-such-skill")).toThrow(/no core skill/u);
  });
});
