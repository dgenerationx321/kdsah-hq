import type { LockedSkill, SkillScope } from "@kdsah-hq/shared";

/** Each agent gets at most about 12 skills (§1.10). */
export const MAX_SKILLS = 12;

/** The core skill that can never be overridden or amended (§1.10.1 precedence). */
export const PROTOCOL_SKILL = "hq-protocol";

export type SkillLayer = "base" | "role" | "custom" | "stack";

export type SkillOrigin =
  | { kind: "core"; name: string }
  | { kind: "third-party"; source: string; skill: string; ref: string; hash: string }
  | { kind: "project"; name: string };

export interface ResolvedSkill {
  /** The folder name in the agent's skills folder. */
  name: string;
  layer: SkillLayer;
  origin: SkillOrigin;
  /** A project skill appended to this core skill as its addendum. */
  addendum?: string;
}

export interface ProjectSkillRef {
  name: string;
  scope?: Omit<SkillScope, "stacks">;
}

export interface SkillInput {
  agent: { id: string; role: string };
  /** The base core skills, then the role's own (from `packages/skills`). */
  core: { base: readonly string[]; role: readonly string[] };
  /** Every core skill name (a project skill with one of these names is an addendum). */
  coreNames: ReadonlySet<string>;
  /** The role file's pinned third-party skills. */
  roleSkills: readonly { source: string; skill: string; ref: string }[];
  /** Ids of the stacks detected in the repository. */
  stacks: readonly string[];
  /** Third-party skills every registry entry lists, with the entry's stack id (detected or not). */
  stackSkills: readonly { stack: string; source: string; skill: string }[];
  /** `skills-lock.json`: the only third-party skills that may be delivered. */
  locked: readonly LockedSkill[];
  /** `<repo>/.kdsah-hq/skills/`. */
  project: readonly ProjectSkillRef[];
  max?: number;
}

export interface SkillResolution {
  skills: ResolvedSkill[];
  warnings: string[];
}

const inScope = (scope: SkillScope | undefined, input: SkillInput): boolean =>
  (scope?.roles === undefined || scope.roles.includes(input.agent.role)) &&
  (scope?.agents === undefined || scope.agents.includes(input.agent.id)) &&
  (scope?.stacks === undefined || scope.stacks.some((s) => input.stacks.includes(s)));

const same = (a: { source: string; skill: string }, b: { source: string; skill: string }) =>
  a.source.toLowerCase() === b.source.toLowerCase() && a.skill === b.skill;

const thirdParty = (entry: LockedSkill): SkillOrigin => ({
  kind: "third-party",
  source: entry.source,
  skill: entry.skill,
  ref: entry.ref,
  hash: entry.hash,
});

/**
 * One agent's skills (§1.10 layers, §1.10.1 precedence, ADR 0028), pure: base and role core skills,
 * the role file's locked third-party skills, user custom (project skills, then locked skills of no other
 * layer), then stack skills. One skill per name — the first layer wins; nothing replaces a core skill (a
 * project skill of a core name becomes its addendum, never for `hq-protocol`); third-party skills only
 * from the lock. Over the cap, stack then custom skills are dropped; base and role core skills never.
 */
export const resolveSkills = (input: SkillInput): SkillResolution => {
  const warnings: string[] = [];
  const skills: ResolvedSkill[] = [];
  // Names compare case-insensitively: on Windows and macOS `React` and `react` are one folder.
  const byName = new Map<string, ResolvedSkill>();
  const coreNames = new Set([...input.coreNames].map((n) => n.toLowerCase()));
  const add = (skill: ResolvedSkill, what: string): void => {
    const key = skill.name.toLowerCase();
    if (coreNames.has(key) && skill.origin.kind !== "core") {
      warnings.push(`${what} is named after the core skill ${skill.name} and was skipped`);
      return;
    }
    if (byName.has(key)) {
      warnings.push(`${what} has the same name as another skill (${skill.name}) and was skipped`);
      return;
    }
    byName.set(key, skill);
    skills.push(skill);
  };

  for (const name of input.core.base)
    add({ name, layer: "base", origin: { kind: "core", name } }, name);
  for (const name of input.core.role)
    add({ name, layer: "role", origin: { kind: "core", name } }, name);

  const used = new Set<LockedSkill>();
  for (const pin of input.roleSkills) {
    const entry = input.locked.find((l) => same(l, pin));
    const what = `The role's skill ${pin.source}/${pin.skill}`;
    if (entry === undefined) {
      warnings.push(`${what} is not in skills-lock.json (install it first) and was skipped`);
      continue;
    }
    used.add(entry);
    if (entry.ref !== pin.ref) {
      warnings.push(`${what} is pinned to ${pin.ref} but locked at ${entry.ref} and was skipped`);
      continue;
    }
    add({ name: entry.skill, layer: "role", origin: thirdParty(entry) }, what);
  }

  for (const ref of input.project) {
    if (!inScope(ref.scope, input)) continue;
    const what = `The project skill ${ref.name}`;
    if (ref.name.toLowerCase() === PROTOCOL_SKILL) {
      warnings.push(
        `${what} would amend ${PROTOCOL_SKILL}, which cannot be changed, and was ignored`,
      );
      continue;
    }
    const core = byName.get(ref.name.toLowerCase());
    if (core?.origin.kind === "core") {
      core.addendum = ref.name;
      continue;
    }
    if (coreNames.has(ref.name.toLowerCase())) {
      warnings.push(`${what} amends a core skill this role does not get, so it was not delivered`);
      continue;
    }
    add({ name: ref.name, layer: "custom", origin: { kind: "project", name: ref.name } }, what);
  }

  // A stack skill: scoped to stacks, or listed by any registry entry. It goes only to repositories
  // where one of its stacks is detected — never to everyone as a custom skill.
  const stacksOf = (entry: LockedSkill): string[] =>
    entry.scope?.stacks ?? input.stackSkills.filter((s) => same(s, entry)).map((s) => s.stack);
  const isStack = (entry: LockedSkill): boolean => stacksOf(entry).length > 0;
  for (const entry of input.locked) {
    if (used.has(entry) || isStack(entry) || !inScope(entry.scope, input)) continue;
    add(
      { name: entry.skill, layer: "custom", origin: thirdParty(entry) },
      `The skill ${entry.source}/${entry.skill}`,
    );
  }
  for (const entry of input.locked) {
    if (used.has(entry) || !isStack(entry) || !inScope(entry.scope, input)) continue;
    if (!stacksOf(entry).some((s) => input.stacks.includes(s))) continue;
    add(
      { name: entry.skill, layer: "stack", origin: thirdParty(entry) },
      `The stack skill ${entry.source}/${entry.skill}`,
    );
  }

  const max = input.max ?? MAX_SKILLS;
  for (const layer of ["stack", "custom"] as const) {
    while (skills.length > max) {
      const index = skills.findLastIndex((s) => s.layer === layer);
      if (index === -1) break;
      const [dropped] = skills.splice(index, 1);
      if (dropped !== undefined) {
        warnings.push(`${dropped.name} was left out: an agent gets at most ${String(max)} skills`);
      }
    }
  }
  return { skills, warnings };
};
