import type { StackEntry } from "@kdsah-hq/shared";

/** What the repository's package files say (read by the daemon; ADR 0028 §8). */
export interface StackManifest {
  /** Package name → the range it declares and the exact version its lockfile resolved. */
  packages: Readonly<Record<string, { declared?: string; locked?: string }>>;
  /** Repository-relative POSIX paths that exist (checked for the entries' `detect.files`). */
  files: ReadonlySet<string>;
}

export interface DetectedStack {
  id: string;
  label: string;
  /** Detecting package → the lockfile's exact version, or "<range> (declared)" without a lockfile. */
  versions: Record<string, string>;
  domains: string[];
  env: string[];
  mcp?: string;
  skills: { source: string; skill: string }[];
  notes: string[];
}

/** Shipped registry entries, with the project's confirmed ones replacing those of the same id. */
export const mergeRegistry = (
  shipped: readonly StackEntry[],
  project: readonly StackEntry[],
): StackEntry[] => {
  const byId = new Map(shipped.map((e) => [e.id, e]));
  for (const entry of project) byId.set(entry.id, entry);
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
};

/**
 * The stacks a repository uses (§1.10 stack registry), pure: an entry matches when one of its packages
 * is declared or locked, or one of its files exists. Each match carries the exact versions — they go
 * into every agent's context — and the entry's machine facts.
 */
export const detectStacks = (
  entries: readonly StackEntry[],
  manifest: StackManifest,
): DetectedStack[] =>
  entries.flatMap((entry): DetectedStack[] => {
    const versions: Record<string, string> = {};
    for (const name of entry.detect.packages) {
      const found = manifest.packages[name];
      if (found?.locked !== undefined) versions[name] = found.locked;
      else if (found?.declared !== undefined) versions[name] = `${found.declared} (declared)`;
    }
    const byFile = entry.detect.files.some((f) => manifest.files.has(f));
    if (Object.keys(versions).length === 0 && !byFile) return [];
    return [
      {
        id: entry.id,
        label: entry.label,
        versions,
        domains: [...entry.domains],
        env: [...entry.env],
        ...(entry.mcp === undefined ? {} : { mcp: entry.mcp }),
        skills: entry.skills.map((s) => ({ ...s })),
        notes: [...entry.notes],
      },
    ];
  });
