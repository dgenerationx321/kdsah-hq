import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  detectStacks,
  mergeRegistry,
  resolveSkills,
  type DetectedStack,
  type KnowledgeFiles,
  type SkillResolution,
} from "@kdsah-hq/core";
import type { RoleFile, RoleId, StackEntry } from "@kdsah-hq/shared";
import {
  allCoreSkills,
  BASE_SKILLS,
  loadCoreSkill,
  loadRole,
  loadShippedRegistry,
  ROLE_SKILLS,
  V1_ROLES,
} from "@kdsah-hq/skills";
import { createSkillCache, type SkillCache, type SkillCacheOptions } from "./cache.js";
import { readSkillFolder, type SkillFile } from "./folder.js";
import { manifestSignature, readStackManifest } from "./manifest.js";
import {
  PROJECT_REGISTRY_DIR,
  readKnowledge,
  readProjectRegistry,
  readProjectSkills,
  readSkillsLock,
} from "./project.js";

/**
 * One skill to write into a workspace: the exact files that were read and (for third-party skills)
 * verified — never re-read from disk at copy time — and a project addendum for its SKILL.md.
 */
export interface Deliverable {
  name: string;
  files: SkillFile[];
  addendum?: { from: string; body: string };
}

export interface AgentSkills {
  resolution: SkillResolution;
  deliverables: Deliverable[];
  stacks: DetectedStack[];
  knowledge: KnowledgeFiles | undefined;
  /** The role file from `packages/skills/roles/` (undefined for a custom role). */
  role: RoleFile | undefined;
  /** Everything worth telling the user: skipped skills, unreadable files. */
  warnings: string[];
}

export interface SkillContext {
  /** The third-party skill cache (install previews share it, so one skill is fetched at a time). */
  readonly cache: SkillCache;
  /** The repository's detected stacks (cached until a package file or registry entry changes). */
  stacksOf(repoRoot: string): { stacks: DetectedStack[]; warnings: string[] };
  /** One agent's skills, verified and ready to copy, with what its role file needs. */
  forAgent(input: { repoRoot: string; agent: { id: string; role: string } }): Promise<AgentSkills>;
}

const isV1Role = (role: string): role is RoleId => (V1_ROLES as readonly string[]).includes(role);

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Sizes and change times of the project's registry files: reparsed only when this changes. */
const registrySignature = (repoRoot: string): string => {
  const dir = join(repoRoot, PROJECT_REGISTRY_DIR);
  try {
    return readdirSync(dir)
      .sort()
      .map((f) => {
        const s = statSync(join(dir, f));
        return `${f}:${String(s.size)}:${String(s.mtimeMs)}`;
      })
      .join("|");
  } catch {
    return "-";
  }
};

/** How long a stack detection is reused without looking at the files again. */
const FRESH_MS = 5_000;

/**
 * Skill delivery's inputs per project and agent (§1.10, ADR 0028): the shipped and project stack
 * registry, the detected stacks, the lock, project skills and knowledge — read from the user's checkout,
 * where HQ reads all committed project config — and the resolved, hash-verified skills for an agent.
 */
export const createSkillContext = (
  options: SkillCacheOptions & { shipped?: readonly StackEntry[]; now?: () => number },
): SkillContext => {
  const shipped = options.shipped ?? loadShippedRegistry();
  const now = options.now ?? Date.now;
  const coreNames = new Set(allCoreSkills());
  const cache = createSkillCache(options);
  const detected = new Map<
    string,
    {
      checkedAt: number;
      registry: string;
      entries: StackEntry[];
      registryWarnings: string[];
      manifest: string;
      stacks: DetectedStack[];
      warnings: string[];
    }
  >();

  const stacksOf: SkillContext["stacksOf"] = (repoRoot) => {
    const hit = detected.get(repoRoot);
    if (hit !== undefined && now() - hit.checkedAt < FRESH_MS) return hit;
    const registry = registrySignature(repoRoot);
    let entries = hit?.entries;
    let registryWarnings = hit?.registryWarnings ?? [];
    if (entries === undefined || hit?.registry !== registry) {
      const project = readProjectRegistry(repoRoot);
      entries = mergeRegistry(shipped, project.value);
      registryWarnings = project.warnings;
    }
    const manifest = manifestSignature(repoRoot, entries);
    if (hit?.registry === registry && hit.manifest === manifest) {
      hit.checkedAt = now();
      return hit;
    }
    const read = readStackManifest(repoRoot, entries);
    const result = {
      checkedAt: now(),
      registry,
      entries,
      registryWarnings,
      manifest,
      stacks: detectStacks(entries, read.manifest),
      warnings: [...registryWarnings, ...read.warnings],
    };
    detected.set(repoRoot, result);
    return result;
  };

  return {
    cache,
    stacksOf,

    async forAgent({ repoRoot, agent }) {
      const role = isV1Role(agent.role) ? loadRole(agent.role) : undefined;
      const { stacks, warnings: stackWarnings } = stacksOf(repoRoot);
      const entries = detected.get(repoRoot)?.entries ?? shipped;
      const lock = readSkillsLock(repoRoot);
      const project = readProjectSkills(repoRoot);
      const resolution = resolveSkills({
        agent,
        core: { base: BASE_SKILLS, role: isV1Role(agent.role) ? ROLE_SKILLS[agent.role] : [] },
        coreNames,
        roleSkills: role?.skills ?? [],
        stacks: stacks.map((s) => s.id),
        stackSkills: entries.flatMap((e) => e.skills.map((s) => ({ stack: e.id, ...s }))),
        locked: lock.value,
        project: project.value,
      });
      const warnings = [
        ...stackWarnings,
        ...lock.warnings,
        ...project.warnings,
        ...resolution.warnings,
      ];
      const deliverables: Deliverable[] = [];
      for (const skill of resolution.skills) {
        const origin = skill.origin;
        try {
          if (origin.kind === "core") {
            const own = project.value.find((p) => p.name === skill.addendum);
            deliverables.push({
              name: skill.name,
              files: readSkillFolder(loadCoreSkill(origin.name).dir),
              ...(own === undefined
                ? {}
                : { addendum: { from: `.kdsah-hq/skills/${own.name}`, body: own.body } }),
            });
          } else if (origin.kind === "project") {
            const own = project.value.find((p) => p.name === origin.name);
            if (own !== undefined) {
              deliverables.push({ name: skill.name, files: readSkillFolder(own.dir) });
            }
          } else {
            const entry = lock.value.find(
              (l) => l.source === origin.source && l.skill === origin.skill && l.ref === origin.ref,
            );
            if (entry !== undefined) {
              deliverables.push({ name: skill.name, files: await cache.verified(entry) });
            }
          }
        } catch (error) {
          warnings.push(`${skill.name} was not delivered: ${message(error)}`);
        }
      }
      return {
        resolution,
        deliverables,
        stacks,
        knowledge: readKnowledge(repoRoot),
        role,
        warnings,
      };
    },
  };
};
