import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { diffSkillFiles, type SkillDiff } from "@kdsah-hq/core";
import {
  HqError,
  SKILLS_LOCK_PATH,
  SKILLS_LOCK_VERSION,
  SkillsLockSchema,
  type LockedSkill,
  type SkillScope,
  type StackEntry,
} from "@kdsah-hq/shared";
import { loadShippedRegistry, VERIFIED_SOURCES } from "@kdsah-hq/skills";
import { fetchSkill, verifiedSkill, type SkillCacheOptions, type SkillPin } from "./cache.js";
import { hashSkillFiles, listScripts, readSkillFolder, toSkillFiles } from "./folder.js";
import { readSkillsLock } from "./project.js";

export interface SkillPreview {
  /** The lock entry an install would write. */
  entry: LockedSkill;
  files: string[];
  /** Files that can run — shown to the user before install (§1.10). */
  scripts: string[];
  /** Against the locked version of the same skill, when one exists and is still available. */
  diff?: SkillDiff;
  /** The locked entry this replaces. */
  replaces?: LockedSkill;
}

const same = (a: { source: string; skill: string }, b: { source: string; skill: string }) =>
  a.source.toLowerCase() === b.source.toLowerCase() && a.skill === b.skill;

/**
 * The trust tier (ADR 0028 §6): Official when a shipped stack registry entry lists the skill (the
 * vendor's own), Verified when its source is on HQ's verified list, otherwise Community.
 */
export const trustOf = (
  pin: { source: string; skill: string },
  shipped: readonly StackEntry[] = loadShippedRegistry(),
): LockedSkill["trust"] => {
  if (shipped.some((e) => e.skills.some((s) => same(s, pin)))) return "official";
  if (VERIFIED_SOURCES.some((s) => s.toLowerCase() === pin.source.toLowerCase())) return "verified";
  return "community";
};

/**
 * What installing (or updating to) a skill at a commit would mean (§1.10 skill safety): it is fetched
 * into the cache and hashed; the preview shows its tier, files, scripts and, for an update, the diff.
 * Nothing is written to the project.
 */
export const previewSkill = async (
  repoRoot: string,
  pin: SkillPin & { scope?: SkillScope },
  options: SkillCacheOptions & { shipped?: readonly StackEntry[] },
): Promise<SkillPreview> => {
  const dir = await fetchSkill(pin, options);
  const files = readSkillFolder(dir);
  const entry: LockedSkill = {
    source: pin.source,
    skill: pin.skill,
    ref: pin.ref,
    hash: hashSkillFiles(files),
    trust: trustOf(pin, options.shipped),
    scripts: listScripts(files),
    ...(pin.scope === undefined ? {} : { scope: pin.scope }),
  };
  const replaces = readSkillsLock(repoRoot).value.find((l) => same(l, pin));
  let diff: SkillDiff | undefined;
  if (replaces !== undefined) {
    try {
      const before = await verifiedSkill(replaces, options);
      diff = diffSkillFiles(toSkillFiles(before.files), toSkillFiles(files));
    } catch {
      diff = undefined; // the old version is gone or changed: the user sees the new files in full
    }
  }
  return {
    entry,
    files: files.map((f) => f.path),
    scripts: entry.scripts,
    ...(diff === undefined ? {} : { diff }),
    ...(replaces === undefined ? {} : { replaces }),
  };
};

/**
 * Writes the previewed skill into `skills-lock.json` (replacing the same source and skill) after the
 * user agreed to it. The file is committed by the user; HQ delivers only what it pins.
 */
export const installSkill = (repoRoot: string, preview: SkillPreview): void => {
  const current = readSkillsLock(repoRoot);
  if (current.warnings.length > 0) {
    throw new HqError("CONFIG_INVALID", current.warnings.join("; "), {
      fix: `Fix ${SKILLS_LOCK_PATH} first; HQ will not rewrite a lock it cannot read.`,
    });
  }
  const skills = [...current.value.filter((l) => !same(l, preview.entry)), preview.entry].sort(
    (a, b) => a.source.localeCompare(b.source) || a.skill.localeCompare(b.skill),
  );
  const lock = SkillsLockSchema.parse({ version: SKILLS_LOCK_VERSION, skills });
  const path = join(repoRoot, SKILLS_LOCK_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(lock, null, 2)}\n`);
};
