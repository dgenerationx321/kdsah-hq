import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { runGit } from "@kdsah-hq/adapters-git";
import { HqError, type LockedSkill } from "@kdsah-hq/shared";
import { hashSkillFiles, readSkillFolder, type SkillFile } from "./folder.js";

export interface SkillPin {
  source: string;
  skill: string;
  ref: string;
}

export interface SkillCacheOptions {
  /** `~/.kdsah-hq/skills-cache`. */
  cacheDir: string;
  /** The git URL of a source (default `https://github.com/<source>.git`; tests use a local repo). */
  gitUrl?: (source: string) => string;
}

const SOURCE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/u;
const SKILL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const SHA = /^[0-9a-f]{40}$/u;

const check = (pin: SkillPin): void => {
  if (!SOURCE.test(pin.source) || pin.source.includes("..")) {
    throw new HqError("VALIDATION_FAILED", `"${pin.source}" is not an owner/repo source`);
  }
  if (!SKILL.test(pin.skill) || pin.skill.includes("..")) {
    throw new HqError("VALIDATION_FAILED", `"${pin.skill}" is not a skill name`);
  }
  if (!SHA.test(pin.ref)) {
    throw new HqError("VALIDATION_FAILED", `"${pin.ref}" is not a full commit SHA`);
  }
};

/** `<cache>/<owner>/<repo>@<sha>/<skill>/` (§1.10.1), shared by every project. */
export const cachedSkillDir = (cacheDir: string, pin: SkillPin): string => {
  check(pin);
  const [owner = "", repo = ""] = pin.source.toLowerCase().split("/");
  return join(cacheDir, owner, `${repo}@${pin.ref}`, pin.skill);
};

/** The `name` in a SKILL.md's frontmatter, if it has one. */
const skillName = (file: string): string | undefined => {
  const text = readFileSync(file, "utf8")
    .replace(/^\uFEFF/u, "")
    .replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(text);
  if (match === null) return undefined;
  try {
    const front: unknown = parseYaml(match[1] ?? "");
    return typeof front === "object" &&
      front !== null &&
      "name" in front &&
      typeof front.name === "string"
      ? front.name
      : undefined;
  } catch {
    return undefined;
  }
};

/** The folder holding the skill: `skills/<skill>/`, `<skill>/`, then any folder whose SKILL.md names it. */
const findSkill = (repo: string, skill: string): string | undefined => {
  for (const candidate of [
    join(repo, "skills", skill),
    join(repo, skill),
    join(repo, ".claude", "skills", skill),
  ]) {
    if (existsSync(join(candidate, "SKILL.md"))) return candidate;
  }
  const search = (dir: string, depth: number): string | undefined => {
    if (depth > 4) return undefined;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === ".git" || entry.name === "node_modules") continue;
      const sub = join(dir, entry.name);
      const file = join(sub, "SKILL.md");
      if (existsSync(file) && skillName(file) === skill) return sub;
      const found = search(sub, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return search(repo, 0);
};

/**
 * Downloads one skill at one commit into the cache (ADR 0028 §5): a shallow fetch of exactly that
 * commit (a full fetch when the server refuses one), the skill's folder copied in whole and moved into
 * place in one step. Returns the cached folder.
 */
export const fetchSkill = async (pin: SkillPin, options: SkillCacheOptions): Promise<string> => {
  const target = cachedSkillDir(options.cacheDir, pin);
  const work = join(options.cacheDir, `.fetch-${randomBytes(6).toString("hex")}`);
  const url = options.gitUrl?.(pin.source) ?? `https://github.com/${pin.source}.git`;
  mkdirSync(work, { recursive: true, mode: 0o700 });
  try {
    const repo = join(work, "repo");
    await runGit(["init", "--quiet", repo], { cwd: work });
    try {
      await runGit(["fetch", "--quiet", "--depth", "1", url, pin.ref], {
        cwd: repo,
        timeoutMs: 120_000,
      });
    } catch {
      await runGit(["fetch", "--quiet", url], { cwd: repo, timeoutMs: 300_000 });
    }
    await runGit(["-c", "advice.detachedHead=false", "checkout", "--quiet", pin.ref], {
      cwd: repo,
    });
    const found = findSkill(repo, pin.skill);
    if (found === undefined) {
      throw new HqError(
        "NOT_FOUND",
        `${pin.source} has no skill ${pin.skill} at ${pin.ref.slice(0, 12)}`,
      );
    }
    readSkillFolder(found); // refuses links and oversized skills before anything is cached
    const staged = join(work, "skill");
    cpSync(found, staged, {
      recursive: true,
      filter: (src) => !src.split(/[\\/]/u).includes(".git"),
    });
    rmSync(target, { recursive: true, force: true });
    mkdirSync(dirname(target), { recursive: true });
    renameSync(staged, target);
    return target;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

export interface VerifiedSkill {
  dir: string;
  files: SkillFile[];
}

/**
 * The locked skill from the cache, its hash checked against the lock before every delivery; a missing or
 * changed copy is fetched again once, and a skill that still does not match is refused (fail closed).
 */
export const verifiedSkill = async (
  entry: LockedSkill,
  options: SkillCacheOptions,
): Promise<VerifiedSkill> => {
  const dir = cachedSkillDir(options.cacheDir, entry);
  const matches = (): SkillFile[] | undefined => {
    if (!existsSync(dir)) return undefined;
    try {
      const files = readSkillFolder(dir);
      return hashSkillFiles(files) === entry.hash ? files : undefined;
    } catch {
      return undefined;
    }
  };
  const cached = matches();
  if (cached !== undefined) return { dir, files: cached };
  await fetchSkill(entry, options);
  const fetched = matches();
  if (fetched === undefined) {
    throw new HqError(
      "VALIDATION_FAILED",
      `${entry.source}/${entry.skill} at ${entry.ref.slice(0, 12)} does not match its hash in skills-lock.json`,
      { fix: "Review the skill and update it explicitly; HQ never delivers a skill that changed." },
    );
  }
  return { dir, files: fetched };
};
