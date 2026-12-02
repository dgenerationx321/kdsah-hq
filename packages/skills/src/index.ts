import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import {
  HqError,
  parsePrices,
  parseRoleFile,
  parseStackEntry,
  SkillFrontmatterSchema,
  type RoleFile,
  type Prices,
  type RoleId,
  type StackEntry,
} from "@kdsah-hq/shared";

/**
 * KDSah-HQ's own way of working (§1.10, §1.10.1): the seven v1 role files and the core skills, shipped
 * inside the package. Both `src/` and `dist/` sit one level below the package root, where `roles/` and
 * `core/` live.
 */
export const SKILLS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The seven v1 roles (§1.10 table). */
export const V1_ROLES: readonly RoleId[] = [
  "lead",
  "pm",
  "frontend-dev",
  "backend-dev",
  "qa",
  "security-engineer",
  "reviewer",
];

/** Core skills every agent gets; `hq-protocol` can never be overridden (§1.10.1 precedence). */
export const BASE_SKILLS = ["hq-protocol", "git-workflow"] as const;

/** Core skills per role (§1.10.1 table), on top of the base skills. */
export const ROLE_SKILLS: Readonly<Record<RoleId, readonly string[]>> = {
  lead: ["lead-prd-analysis", "lead-planning", "lead-team-proposal", "lead-milestone-review"],
  pm: ["pm-clarifying-questions", "pm-spec-writing"],
  "frontend-dev": ["dev-task-workflow", "handoff-writing"],
  "backend-dev": ["dev-task-workflow", "handoff-writing"],
  qa: ["qa-gate"],
  "security-engineer": ["security-gate"],
  reviewer: ["review-gate"],
};

/** The parts every core skill has, in the §2.7 shape. */
const REQUIRED_SECTIONS: readonly RegExp[] = [
  /^## Hard rules$/mu,
  /^## Procedure$/mu,
  /^## (Task )?[Tt]emplate$/mu,
  /^## Expected HQ rejections$/mu,
];

export interface CoreSkill {
  name: string;
  description: string;
  /** The Markdown after the frontmatter. */
  body: string;
  /** The skill's folder (copied whole into an agent's workspace). */
  dir: string;
}

/** The core skills an agent of this role gets: the base ones, then the role's own. */
export const coreSkillsFor = (role: RoleId): string[] => [...BASE_SKILLS, ...ROLE_SKILLS[role]];

/** Every core skill name, each once. */
export const allCoreSkills = (): string[] => [
  ...new Set([...BASE_SKILLS, ...Object.values(ROLE_SKILLS).flat()]),
];

export const loadRole = (id: RoleId): RoleFile => {
  const path = join(SKILLS_ROOT, "roles", `${id}.yaml`);
  if (!existsSync(path)) throw new HqError("NOT_FOUND", `There is no role file for ${id}`);
  const role = parseRoleFile(readFileSync(path, "utf8"), `roles/${id}.yaml`);
  if (role.id !== id) {
    throw new HqError("CONFIG_INVALID", `roles/${id}.yaml says its id is ${role.id}`);
  }
  return role;
};

export const loadRoles = (): RoleFile[] => V1_ROLES.map((id) => loadRole(id));

const SKILL_NAME = /^[a-z][a-z0-9-]{1,63}$/u;

/** Fenced code blocks, which may contain headings that are not the skill's own sections. */
const withoutFences = (markdown: string): string => markdown.replaceAll(/^```[\s\S]*?^```/gmu, "");

/**
 * Reads a core skill and checks its frontmatter and its four §2.7 parts. `root` is this package by
 * default (tests pass their own).
 */
export const loadCoreSkill = (name: string, root: string = SKILLS_ROOT): CoreSkill => {
  if (!SKILL_NAME.test(name)) {
    throw new HqError("VALIDATION_FAILED", `"${name}" is not a skill name`);
  }
  const dir = join(root, "core", name);
  const path = join(dir, "SKILL.md");
  if (!existsSync(path)) throw new HqError("NOT_FOUND", `There is no core skill ${name}`);
  const text = readFileSync(path, "utf8")
    .replace(/^\uFEFF/u, "")
    .replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(text);
  if (match === null) {
    throw new HqError("CONFIG_INVALID", `core/${name}/SKILL.md has no frontmatter`);
  }
  const front = SkillFrontmatterSchema.safeParse(parseYaml(match[1] ?? ""));
  if (!front.success) {
    throw new HqError("CONFIG_INVALID", `core/${name}/SKILL.md has invalid frontmatter`, {
      cause: front.error,
    });
  }
  if (front.data.name !== name) {
    throw new HqError("CONFIG_INVALID", `core/${name}/SKILL.md is named ${front.data.name}`);
  }
  const body = match[2] ?? "";
  const outline = withoutFences(body);
  const missing = REQUIRED_SECTIONS.filter((section) => !section.test(outline));
  if (missing.length > 0) {
    throw new HqError(
      "CONFIG_INVALID",
      `core/${name}/SKILL.md lacks ${missing.map((m) => m.source).join(", ")}`,
    );
  }
  return { name, description: front.data.description, body, dir };
};

/** The folders under `core/` (each must be a listed core skill). */
export const coreSkillDirs = (): string[] =>
  readdirSync(join(SKILLS_ROOT, "core"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

/**
 * Third-party skill sources HQ ships as "Verified" (§1.10 trust tiers, ADR 0028). Empty until a review
 * process exists (OQ-20): skills are Official (listed by a stack registry entry) or Community.
 */
export const VERIFIED_SOURCES: readonly string[] = [];

/** Reads every `*.yaml` stack registry entry in a folder (each validated; the file name is its id). */
export const loadRegistryDir = (dir: string, label: string): StackEntry[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(".yaml"))
    .sort()
    .map((file) => {
      const entry = parseStackEntry(readFileSync(join(dir, file), "utf8"), `${label}/${file}`);
      if (`${entry.id}.yaml` !== file) {
        throw new HqError("CONFIG_INVALID", `${label}/${file} says its id is ${entry.id}`);
      }
      return entry;
    });
};

/** The stack registry entries shipped with HQ (`packages/skills/registry/`). */
export const loadShippedRegistry = (root: string = SKILLS_ROOT): StackEntry[] =>
  loadRegistryDir(join(root, "registry"), "registry");

/** The price table shipped with HQ (`packages/skills/prices.json`, §1.14, ADR 0032). */
export const loadShippedPrices = (root: string = SKILLS_ROOT): Prices =>
  parsePrices(readFileSync(join(root, "prices.json"), "utf8"), "packages/skills/prices.json");
