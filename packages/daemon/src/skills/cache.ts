import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { readGitBlob, runGit } from "@kdsah-hq/adapters-git";
import { HqError, type LockedSkill } from "@kdsah-hq/shared";
import {
  hashSkillFiles,
  MAX_SKILL_BYTES,
  MAX_SKILL_FILES,
  readSkillFolder,
  type SkillFile,
} from "./folder.js";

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
  /** How long a failed fetch or a hash mismatch is not retried (default 5 minutes). */
  retryAfterMs?: number;
  now?: () => number;
}

const SOURCE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/u;
const SKILL = /^[a-z0-9][a-z0-9._-]{0,99}$/u;
const SHA = /^[0-9a-f]{40}$/u;
/** A SKILL.md read only to learn its name is small; anything larger is not a skill's front page. */
const MAX_FRONT_PAGE = 64 * 1024;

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

interface TreeEntry {
  mode: string;
  type: string;
  sha: string;
  size: number;
  path: string;
}

/** `git ls-tree -r -l -z`: every entry of the commit's tree, with modes and sizes. */
const listTree = async (repo: string, ref: string): Promise<TreeEntry[]> => {
  const { stdout } = await runGit(["ls-tree", "-r", "-l", "-z", "--full-tree", ref], {
    cwd: repo,
  });
  return stdout
    .split("\0")
    .filter((line) => line !== "")
    .flatMap((line): TreeEntry[] => {
      const match = /^(\d+) (\w+) ([0-9a-f]+)\s+(-|\d+)\t(.+)$/su.exec(line);
      if (match === null) return [];
      return [
        {
          mode: match[1] ?? "",
          type: match[2] ?? "",
          sha: match[3] ?? "",
          size: match[4] === "-" ? 0 : Number(match[4]),
          path: match[5] ?? "",
        },
      ];
    });
};

const isFile = (e: TreeEntry): boolean =>
  e.type === "blob" && (e.mode === "100644" || e.mode === "100755");

/** The `name` in a SKILL.md's frontmatter, if it has one. */
const nameIn = (bytes: Buffer): string | undefined => {
  const text = bytes
    .toString("utf8")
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

/**
 * The skill's folder in the tree: `skills/<skill>/`, `<skill>/`, `.claude/skills/<skill>/`, then any
 * folder (at most five deep) whose SKILL.md names it. Only regular files count — a symbolic link in the
 * tree is never followed, so nothing outside the repository can be reached.
 */
const findSkill = async (
  repo: string,
  entries: readonly TreeEntry[],
  skill: string,
): Promise<string | undefined> => {
  const pages = new Map(
    entries.filter((e) => isFile(e) && /(^|\/)SKILL\.md$/u.test(e.path)).map((e) => [e.path, e]),
  );
  for (const prefix of [`skills/${skill}`, skill, `.claude/skills/${skill}`]) {
    if (pages.has(`${prefix}/SKILL.md`)) return prefix;
  }
  const candidates = [...pages.values()]
    .filter((e) => e.path.includes("/") && e.path.split("/").length <= 6)
    .filter((e) => e.size <= MAX_FRONT_PAGE)
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  for (const page of candidates) {
    if (nameIn(await readGitBlob(repo, page.sha, MAX_FRONT_PAGE)) === skill) {
      return page.path.slice(0, -"/SKILL.md".length);
    }
  }
  return undefined;
};

/** The skill's files read straight from the commit's tree (ADR 0028 §5): exactly the committed bytes. */
const readSkillFromTree = async (repo: string, pin: SkillPin): Promise<SkillFile[]> => {
  const entries = await listTree(repo, pin.ref);
  const prefix = await findSkill(repo, entries, pin.skill);
  if (prefix === undefined) {
    throw new HqError(
      "NOT_FOUND",
      `${pin.source} has no skill ${pin.skill} at ${pin.ref.slice(0, 12)}`,
    );
  }
  const inside = entries.filter((e) => e.path.startsWith(`${prefix}/`));
  const odd = inside.find((e) => !isFile(e));
  if (odd !== undefined) {
    throw new HqError(
      "VALIDATION_FAILED",
      `The skill contains a symbolic link or submodule (${odd.path.slice(prefix.length + 1)})`,
      { fix: "Skills are copied, never linked; only plain files are accepted." },
    );
  }
  const total = inside.reduce((sum, e) => sum + e.size, 0);
  if (inside.length > MAX_SKILL_FILES || total > MAX_SKILL_BYTES) {
    throw new HqError(
      "VALIDATION_FAILED",
      `The skill is too large (at most ${String(MAX_SKILL_FILES)} files and 5 MB)`,
    );
  }
  const files: SkillFile[] = [];
  for (const entry of inside) {
    const path = entry.path.slice(prefix.length + 1);
    if (path.split("/").some((part) => part === "" || part === "." || part === "..")) {
      throw new HqError("VALIDATION_FAILED", `The skill has an unsafe path (${path})`);
    }
    files.push({ path, bytes: await readGitBlob(repo, entry.sha, MAX_SKILL_BYTES + 1) });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};

/** Writes files into a fresh folder, then moves it into place in one step. */
const publish = (cacheDir: string, target: string, files: readonly SkillFile[]): void => {
  const staged = join(cacheDir, `.stage-${randomBytes(6).toString("hex")}`);
  try {
    mkdirSync(staged, { recursive: true });
    for (const file of files) {
      const path = join(staged, ...file.path.split("/"));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.bytes);
    }
    rmSync(target, { recursive: true, force: true });
    mkdirSync(dirname(target), { recursive: true });
    renameSync(staged, target);
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
};

export interface SkillCache {
  /** Downloads a skill at a commit (always), stores it in the cache and returns its files. */
  fetch(pin: SkillPin): Promise<SkillFile[]>;
  /**
   * A locked skill's files, checked against the lock's hash before every delivery: the cached copy if
   * it matches, else fetched once; a skill that still does not match is refused (fail closed) and not
   * retried for a while, so a lasting fault never slows every agent start.
   */
  verified(entry: LockedSkill): Promise<SkillFile[]>;
}

const mismatch = (entry: LockedSkill): HqError =>
  new HqError(
    "VALIDATION_FAILED",
    `${entry.source}/${entry.skill} at ${entry.ref.slice(0, 12)} does not match its hash in skills-lock.json`,
    { fix: "Review the skill and update it explicitly; HQ never delivers a skill that changed." },
  );

/**
 * Third-party skills in `~/.kdsah-hq/skills-cache` (§1.10.1, ADR 0028 §5). Each fetch reads exactly
 * the pinned commit's blobs — no checkout, so the user's git settings (line endings, filters, links)
 * cannot change a byte — and one skill is fetched or verified at a time (single flight per skill).
 */
export const createSkillCache = (options: SkillCacheOptions): SkillCache => {
  const now = options.now ?? Date.now;
  const retryAfter = options.retryAfterMs ?? 5 * 60_000;
  const running = new Map<string, Promise<unknown>>();
  const failed = new Map<string, { until: number; error: unknown }>();

  /** One job per skill at a time; the next waits for the previous one. */
  const serial = <T>(key: string, job: () => Promise<T>): Promise<T> => {
    const previous = running.get(key) ?? Promise.resolve();
    const next = previous.then(job, job);
    running.set(key, next);
    next
      .finally(() => {
        if (running.get(key) === next) running.delete(key);
      })
      .catch(() => undefined);
    return next;
  };

  const fetchNow = async (pin: SkillPin): Promise<SkillFile[]> => {
    const target = cachedSkillDir(options.cacheDir, pin);
    const work = join(options.cacheDir, `.fetch-${randomBytes(6).toString("hex")}`);
    const url = options.gitUrl?.(pin.source) ?? `https://github.com/${pin.source}.git`;
    try {
      await runGit(["init", "--quiet", "--bare", work], { cwd: options.cacheDir });
      try {
        await runGit(["fetch", "--quiet", "--depth", "1", url, pin.ref], {
          cwd: work,
          timeoutMs: 120_000,
        });
      } catch {
        // Servers that refuse a fetch by commit id: fetch the branches and find the commit there.
        await runGit(["fetch", "--quiet", url, "+refs/heads/*:refs/heads/*"], {
          cwd: work,
          timeoutMs: 300_000,
        });
      }
      const files = await readSkillFromTree(work, pin);
      publish(options.cacheDir, target, files);
      return files;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  };

  return {
    fetch: async (pin) => {
      const key = cachedSkillDir(options.cacheDir, pin);
      mkdirSync(options.cacheDir, { recursive: true });
      return await serial(key, () => fetchNow(pin));
    },

    verified: async (entry) => {
      const key = cachedSkillDir(options.cacheDir, entry);
      const memoKey = `${key}#${entry.hash}`;
      mkdirSync(options.cacheDir, { recursive: true });
      return await serial(key, async () => {
        if (existsSync(key)) {
          try {
            const files = readSkillFolder(key);
            if (hashSkillFiles(files) === entry.hash) return files;
          } catch {
            // a damaged copy is fetched again below
          }
        }
        const memo = failed.get(memoKey);
        if (memo !== undefined && memo.until > now()) throw memo.error;
        try {
          const files = await fetchNow(entry);
          if (hashSkillFiles(files) !== entry.hash) {
            rmSync(key, { recursive: true, force: true });
            throw mismatch(entry);
          }
          failed.delete(memoKey);
          return files;
        } catch (error) {
          failed.set(memoKey, { until: now() + retryAfter, error });
          throw error;
        }
      });
    },
  };
};
