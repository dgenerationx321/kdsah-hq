import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { runGit } from "@kdsah-hq/adapters-git";
import type { Deliverable } from "./context.js";
import { writeSkillFile } from "./folder.js";

/** The skill folders HQ may write into (one per agent CLI, §1.10.1). */
export const SKILL_DIRS = [".claude/skills", ".agents/skills"] as const;

/** A skill folder name: one path segment, never `.` or `..`. */
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;

/**
 * What HQ copied last time (ADR 0028 §7). It lives in HQ's home, outside the workspace an agent can
 * write, and is validated anyway: only known skill folders and plain names, so it can never point a
 * removal anywhere else.
 */
const ManifestSchema = z.strictObject({
  skillsDir: z.enum(SKILL_DIRS),
  names: z.array(
    z
      .string()
      .regex(SKILL_NAME)
      .refine((n) => !n.includes("..")),
  ),
});
type Manifest = z.infer<typeof ManifestSchema>;

const readManifest = (path: string): Manifest | undefined => {
  try {
    return ManifestSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
};

const writeManifest = (path: string, manifest: Manifest): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
};

/**
 * Top-level folder names under `dir` that git tracks, lowercased (HQ never touches a tracked file,
 * ADR 0014; on Windows and macOS `React` and `react` are one folder).
 */
const trackedNames = async (workspace: string, dir: string): Promise<Set<string>> => {
  const { stdout } = await runGit(["ls-files", "-z", "--", dir], { cwd: workspace });
  const prefix = `${dir}/`;
  return new Set(
    stdout
      .split("\0")
      .filter((p) => p.startsWith(prefix))
      .map((p) => (p.slice(prefix.length).split("/")[0] ?? "").toLowerCase())
      .filter((n) => n !== ""),
  );
};

/**
 * Whether every existing part of `<workspace>/<dir>` is a real folder: a link (the repository may track
 * `.claude` as one) would make HQ write or delete outside the workspace.
 */
const confined = (workspace: string, dir: string): boolean => {
  let path = workspace;
  for (const part of dir.split("/")) {
    path = join(path, part);
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    } catch {
      return true; // the rest does not exist yet: HQ creates real folders
    }
  }
  return true;
};

export interface Delivered {
  /** Workspace-relative folders HQ wrote (for `.git/info/exclude`). */
  paths: string[];
  warnings: string[];
}

/**
 * Writes an agent's resolved skills into `<skillsDir>/<name>/` (§1.10.1 delivery, ADR 0028 §7) on every
 * start, from the exact bytes that were verified: copies, never links, so they work inside sandboxes; a
 * project addendum is appended to its core skill's SKILL.md. Folders HQ wrote before and no longer
 * delivers are removed; a folder git tracks, one HQ did not write, or a skills folder reached through a
 * link is never touched. The manifest (in HQ's home) is written before any copy, so a crash midway
 * never leaves a copy HQ forgets it made.
 */
export const deliverSkills = async (input: {
  workspace: string;
  skillsDir: string;
  skills: readonly Deliverable[];
  /** Where HQ records what it copied, outside the workspace. */
  manifestPath: string;
}): Promise<Delivered> => {
  const { workspace } = input;
  const skillsDir = ManifestSchema.shape.skillsDir.parse(input.skillsDir);
  const warnings: string[] = [];
  const previous = readManifest(input.manifestPath);
  const wanted = input.skills.filter((s) => {
    if (SKILL_NAME.test(s.name) && !s.name.includes("..")) return true;
    warnings.push(`"${s.name}" is not a usable skill folder name, so it was not copied`);
    return false;
  });

  if (previous !== undefined && confined(workspace, previous.skillsDir)) {
    const tracked = await trackedNames(workspace, previous.skillsDir);
    for (const name of previous.names) {
      const keep = previous.skillsDir === skillsDir && wanted.some((s) => s.name === name);
      if (!keep && !tracked.has(name.toLowerCase())) {
        rmSync(join(workspace, previous.skillsDir, name), { recursive: true, force: true });
      }
    }
  }
  if (!confined(workspace, skillsDir)) {
    writeManifest(input.manifestPath, { skillsDir, names: [] });
    return {
      paths: [],
      warnings: [
        ...warnings,
        `${skillsDir} is a link or a file in the repository, so no skill was copied`,
      ],
    };
  }

  const tracked = await trackedNames(workspace, skillsDir);
  // Exact names: on Linux `React` and `react` are two folders, and only HQ's own may be replaced.
  const ours = new Set(previous?.skillsDir === skillsDir ? previous.names : []);
  const toWrite = wanted.filter((skill) => {
    if (tracked.has(skill.name.toLowerCase())) {
      warnings.push(
        `${skillsDir}/${skill.name} is part of the repository, so HQ's skill of that name was not copied`,
      );
      return false;
    }
    if (existsSync(join(workspace, skillsDir, skill.name)) && !ours.has(skill.name)) {
      warnings.push(
        `${skillsDir}/${skill.name} exists and was not written by HQ, so it was left as is`,
      );
      return false;
    }
    return true;
  });
  // Before any copy: everything HQ may have written, so a crash midway is cleaned up next time.
  writeManifest(input.manifestPath, {
    skillsDir,
    names: [
      ...new Set([
        ...(previous?.skillsDir === skillsDir ? previous.names : []),
        ...toWrite.map((s) => s.name),
      ]),
    ],
  });

  for (const skill of toWrite) {
    const target = join(workspace, skillsDir, skill.name);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    for (const file of skill.files) writeSkillFile(target, file);
    if (skill.addendum !== undefined && skill.addendum.body !== "") {
      appendFileSync(
        join(target, "SKILL.md"),
        `\n\n## Project addendum (from ${skill.addendum.from})\n\n${skill.addendum.body}\n`,
      );
    }
  }
  writeManifest(input.manifestPath, { skillsDir, names: toWrite.map((s) => s.name) });
  return { paths: toWrite.map((s) => `${skillsDir}/${s.name}/`), warnings };
};

/**
 * Every folder the manifest says HQ may have written — excluded from git even when a delivery failed
 * midway, so no half-written copy can be committed.
 */
export const manifestPaths = (manifestPath: string): string[] => {
  const manifest = readManifest(manifestPath);
  return manifest === undefined ? [] : manifest.names.map((n) => `${manifest.skillsDir}/${n}/`);
};
