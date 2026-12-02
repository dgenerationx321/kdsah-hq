import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { KnowledgeFiles, ProjectSkillRef } from "@kdsah-hq/core";
import {
  parseSkillsLock,
  ProjectSkillFrontmatterSchema,
  SKILLS_LOCK_PATH,
  parseStackEntry,
  type LockedSkill,
  type StackEntry,
} from "@kdsah-hq/shared";

import { readSkillFolder } from "./folder.js";

/** `<repo>/.kdsah-hq/skills/` (§1.10.1 project skills, committed). */
export const PROJECT_SKILLS_DIR = ".kdsah-hq/skills";
/** `<repo>/.kdsah-hq/registry/` (§2.6, project-confirmed stack entries). */
export const PROJECT_REGISTRY_DIR = ".kdsah-hq/registry";

export interface ProjectSkill extends ProjectSkillRef {
  dir: string;
  /** SKILL.md after its frontmatter (appended when the skill amends a core skill). */
  body: string;
}

export interface Read<T> {
  value: T;
  warnings: string[];
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * `skills-lock.json`. A damaged lock delivers no third-party skill at all (fail closed) and says why.
 */
export const readSkillsLock = (repoRoot: string): Read<LockedSkill[]> => {
  const path = join(repoRoot, SKILLS_LOCK_PATH);
  if (!existsSync(path)) return { value: [], warnings: [] };
  try {
    return { value: parseSkillsLock(readFileSync(path, "utf8")).skills, warnings: [] };
  } catch (error) {
    return {
      value: [],
      warnings: [
        `${SKILLS_LOCK_PATH} is not valid, so no third-party skill is delivered: ${message(error)}`,
      ],
    };
  }
};

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u;

/** The project's own skills: each folder with a valid SKILL.md named after it, no links, not too big. */
export const readProjectSkills = (repoRoot: string): Read<ProjectSkill[]> => {
  const root = join(repoRoot, PROJECT_SKILLS_DIR);
  if (!isDir(root)) return { value: [], warnings: [] };
  const skills: ProjectSkill[] = [];
  const warnings: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const label = `${PROJECT_SKILLS_DIR}/${entry.name}`;
    try {
      readSkillFolder(dir);
      const text = readFileSync(join(dir, "SKILL.md"), "utf8")
        .replace(/^\uFEFF/u, "")
        .replaceAll("\r\n", "\n");
      const match = FRONTMATTER.exec(text);
      if (match === null) throw new Error("SKILL.md has no frontmatter");
      const front = ProjectSkillFrontmatterSchema.parse(parseYaml(match[1] ?? ""));
      if (front.name !== entry.name) throw new Error(`SKILL.md is named ${front.name}`);
      skills.push({
        name: front.name,
        dir,
        body: (match[2] ?? "").trim(),
        ...(front.scope === undefined ? {} : { scope: front.scope }),
      });
    } catch (error) {
      warnings.push(`${label} was skipped: ${message(error)}`);
    }
  }
  return { value: skills, warnings };
};

/** The project's confirmed stack entries, each file on its own: a damaged one is skipped with a warning. */
export const readProjectRegistry = (repoRoot: string): Read<StackEntry[]> => {
  const dir = join(repoRoot, PROJECT_REGISTRY_DIR);
  if (!isDir(dir)) return { value: [], warnings: [] };
  const value: StackEntry[] = [];
  const warnings: string[] = [];
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".yaml"))
    .sort()) {
    const label = `${PROJECT_REGISTRY_DIR}/${file}`;
    try {
      const entry = parseStackEntry(readFileSync(join(dir, file), "utf8"), label);
      if (`${entry.id}.yaml` !== file) throw new Error(`it says its id is ${entry.id}`);
      value.push(entry);
    } catch (error) {
      warnings.push(`${label} was not used: ${message(error)}`);
    }
  }
  return { value, warnings };
};

/** A folder (a file of that name — or nothing — reads as no folder). */
const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** `knowledge/` (§1.10): undefined when the repository has none. */
export const readKnowledge = (repoRoot: string): KnowledgeFiles | undefined => {
  const root = join(repoRoot, "knowledge");
  if (!isDir(root)) return undefined;
  const decisionsDir = join(root, "decisions");
  const decisions = isDir(decisionsDir)
    ? readdirSync(decisionsDir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name)
    : [];
  const files: KnowledgeFiles = { decisions };
  const architecture = readText(join(root, "architecture.md"));
  const conventions = readText(join(root, "conventions.md"));
  const lessons = readText(join(root, "lessons.md"));
  return {
    ...files,
    ...(architecture === undefined ? {} : { architecture }),
    ...(conventions === undefined ? {} : { conventions }),
    ...(lessons === undefined ? {} : { lessons }),
  };
};
