import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { runGit } from "@kdsah-hq/adapters-git";
import type { Deliverable } from "./context.js";

/** What HQ copied last time (`.git/kdsah-hq/skills.json`, ADR 0028 §7): only these may be removed. */
const ManifestSchema = z.object({
  skillsDir: z.string(),
  names: z.array(z.string()),
});

const manifestPath = (workspace: string): string =>
  join(workspace, ".git", "kdsah-hq", "skills.json");

const readManifest = (workspace: string): z.infer<typeof ManifestSchema> | undefined => {
  try {
    return ManifestSchema.parse(JSON.parse(readFileSync(manifestPath(workspace), "utf8")));
  } catch {
    return undefined;
  }
};

/** Top-level folder names under `dir` that git tracks (HQ never touches a tracked file, ADR 0014). */
const trackedNames = async (workspace: string, dir: string): Promise<Set<string>> => {
  const { stdout } = await runGit(["ls-files", "-z", "--", dir], { cwd: workspace });
  const prefix = `${dir}/`;
  return new Set(
    stdout
      .split("\0")
      .filter((p) => p.startsWith(prefix))
      .map((p) => p.slice(prefix.length).split("/")[0] ?? "")
      .filter((n) => n !== ""),
  );
};

export interface Delivered {
  /** Workspace-relative folders HQ wrote (for `.git/info/exclude`). */
  paths: string[];
  warnings: string[];
}

/**
 * Copies an agent's resolved skills into `<skillsDir>/<name>/` (§1.10.1 delivery, ADR 0028 §7) on every
 * start: copies, never links, so they work inside sandboxes; a project addendum is appended to its core
 * skill's SKILL.md. Folders HQ wrote before and no longer delivers are removed; a folder git tracks or
 * one HQ did not write is never touched.
 */
export const deliverSkills = async (input: {
  workspace: string;
  skillsDir: string;
  skills: readonly Deliverable[];
}): Promise<Delivered> => {
  const { workspace, skillsDir } = input;
  const warnings: string[] = [];
  const previous = readManifest(workspace);
  const tracked = await trackedNames(workspace, skillsDir);
  const ours = new Set(previous?.skillsDir === skillsDir ? previous.names : []);

  if (previous !== undefined) {
    const before = await trackedNames(workspace, previous.skillsDir);
    for (const name of previous.names) {
      const keep = previous.skillsDir === skillsDir && input.skills.some((s) => s.name === name);
      if (!keep && !before.has(name)) {
        rmSync(join(workspace, previous.skillsDir, name), { recursive: true, force: true });
      }
    }
  }

  const written: string[] = [];
  for (const skill of input.skills) {
    const target = join(workspace, skillsDir, skill.name);
    if (tracked.has(skill.name)) {
      warnings.push(
        `${skillsDir}/${skill.name} is part of the repository, so HQ's skill of that name was not copied`,
      );
      continue;
    }
    if (existsSync(target) && !ours.has(skill.name)) {
      warnings.push(
        `${skillsDir}/${skill.name} exists and was not written by HQ, so it was left as is`,
      );
      continue;
    }
    rmSync(target, { recursive: true, force: true });
    mkdirSync(join(workspace, skillsDir), { recursive: true });
    cpSync(skill.dir, target, { recursive: true });
    if (skill.addendum !== undefined && skill.addendum.body !== "") {
      appendFileSync(
        join(target, "SKILL.md"),
        `\n\n## Project addendum (from ${skill.addendum.from})\n\n${skill.addendum.body}\n`,
      );
    }
    written.push(skill.name);
  }

  mkdirSync(join(workspace, ".git", "kdsah-hq"), { recursive: true });
  writeFileSync(
    manifestPath(workspace),
    `${JSON.stringify({ skillsDir, names: written }, null, 2)}\n`,
  );
  return { paths: written.map((name) => `${skillsDir}/${name}/`), warnings };
};
