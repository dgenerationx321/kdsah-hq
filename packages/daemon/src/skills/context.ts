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
import { verifiedSkill, type SkillCacheOptions } from "./cache.js";
import { manifestSignature, readStackManifest } from "./manifest.js";
import {
  readKnowledge,
  readProjectRegistry,
  readProjectSkills,
  readSkillsLock,
} from "./project.js";

/** One skill to copy into a workspace: its folder, and a project addendum to append to its SKILL.md. */
export interface Deliverable {
  name: string;
  dir: string;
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
  /** The repository's detected stacks (cached until a package file or registry entry changes). */
  stacksOf(repoRoot: string): { stacks: DetectedStack[]; warnings: string[] };
  /** One agent's skills, verified and ready to copy, with what its role file needs. */
  forAgent(input: { repoRoot: string; agent: { id: string; role: string } }): Promise<AgentSkills>;
}

const isV1Role = (role: string): role is RoleId => (V1_ROLES as readonly string[]).includes(role);

/**
 * Skill delivery's inputs per project and agent (§1.10, ADR 0028): the shipped and project stack
 * registry, the detected stacks, the lock, project skills and knowledge — read from the user's checkout,
 * where HQ reads all committed project config — and the resolved, hash-verified skills for an agent.
 */
export const createSkillContext = (
  options: SkillCacheOptions & { shipped?: readonly StackEntry[] },
): SkillContext => {
  const shipped = options.shipped ?? loadShippedRegistry();
  const coreNames = new Set(allCoreSkills());
  const cache = new Map<
    string,
    { signature: string; stacks: DetectedStack[]; warnings: string[] }
  >();

  const stacksOf: SkillContext["stacksOf"] = (repoRoot) => {
    const project = readProjectRegistry(repoRoot);
    const entries = mergeRegistry(shipped, project.value);
    const signature = `${manifestSignature(repoRoot, entries)}#${JSON.stringify(project.value)}`;
    const hit = cache.get(repoRoot);
    if (hit?.signature === signature) return hit;
    const read = readStackManifest(repoRoot, entries);
    const result = {
      signature,
      stacks: detectStacks(entries, read.manifest),
      warnings: [...project.warnings, ...read.warnings],
    };
    cache.set(repoRoot, result);
    return result;
  };

  return {
    stacksOf,

    async forAgent({ repoRoot, agent }) {
      const role = isV1Role(agent.role) ? loadRole(agent.role) : undefined;
      const { stacks, warnings: stackWarnings } = stacksOf(repoRoot);
      const lock = readSkillsLock(repoRoot);
      const project = readProjectSkills(repoRoot);
      const resolution = resolveSkills({
        agent,
        core: { base: BASE_SKILLS, role: isV1Role(agent.role) ? ROLE_SKILLS[agent.role] : [] },
        coreNames,
        roleSkills: role?.skills ?? [],
        stacks: stacks.map((s) => s.id),
        stackSkills: stacks.flatMap((s) => s.skills),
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
        if (origin.kind === "core") {
          const own = project.value.find((p) => p.name === skill.addendum);
          deliverables.push({
            name: skill.name,
            dir: loadCoreSkill(origin.name).dir,
            ...(own === undefined
              ? {}
              : { addendum: { from: `.kdsah-hq/skills/${own.name}`, body: own.body } }),
          });
        } else if (origin.kind === "project") {
          const own = project.value.find((p) => p.name === origin.name);
          if (own !== undefined) deliverables.push({ name: skill.name, dir: own.dir });
        } else {
          const entry = lock.value.find(
            (l) => l.source === origin.source && l.skill === origin.skill && l.ref === origin.ref,
          );
          if (entry === undefined) continue;
          try {
            const verified = await verifiedSkill(entry, options);
            deliverables.push({ name: skill.name, dir: verified.dir });
          } catch (error) {
            warnings.push(
              `${origin.source}/${origin.skill} was not delivered: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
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
