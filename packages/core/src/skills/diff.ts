/** A skill folder's files: POSIX path → its text, or a binary file's SHA-256. */
export type SkillFiles = Readonly<Record<string, string | { sha256: string }>>;

export interface SkillDiff {
  added: string[];
  removed: string[];
  /** Changed files, each with a line diff (`+`/`-`/` ` prefixes); binary files say so. */
  changed: { path: string; diff: string }[];
}

/** Lines beyond which a file's diff is summarised instead of computed (the LCS table is n·m). */
const MAX_LINES = 2_000;

const lineDiff = (before: string, after: string): string => {
  const a = before.replaceAll("\r\n", "\n").split("\n");
  const b = after.replaceAll("\r\n", "\n").split("\n");
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return `(too long to compare line by line: ${String(a.length)} → ${String(b.length)} lines)`;
  }
  // lcs[i][j]: the longest common subsequence of a[i..] and b[j..].
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const row = lcs[i] ?? [];
    const next = lcs[i + 1] ?? [];
    for (let j = b.length - 1; j >= 0; j -= 1) {
      row[j] = a[i] === b[j] ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(` ${a[i] ?? ""}`);
      i += 1;
      j += 1;
    } else if (
      i < a.length &&
      (j >= b.length || (lcs[i + 1]?.[j] ?? 0) >= (lcs[i]?.[j + 1] ?? 0))
    ) {
      // Removals before additions, as in a unified diff.
      out.push(`-${a[i] ?? ""}`);
      i += 1;
    } else {
      out.push(`+${b[j] ?? ""}`);
      j += 1;
    }
  }
  return out.join("\n");
};

/**
 * What an update of a third-party skill changes (§1.10 "updates show a diff"), pure: files added,
 * removed and changed, with a line diff of each changed text file.
 */
export const diffSkillFiles = (before: SkillFiles, after: SkillFiles): SkillDiff => {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const diff: SkillDiff = { added: [], removed: [], changed: [] };
  for (const path of paths) {
    const inBefore = Object.hasOwn(before, path);
    const inAfter = Object.hasOwn(after, path);
    if (!inBefore) diff.added.push(path);
    else if (!inAfter) diff.removed.push(path);
    else {
      const old = before[path] ?? "";
      const now = after[path] ?? "";
      if (typeof old === "string" && typeof now === "string") {
        if (old !== now) diff.changed.push({ path, diff: lineDiff(old, now) });
      } else if (typeof old === "string" || typeof now === "string" || old.sha256 !== now.sha256) {
        diff.changed.push({ path, diff: "(binary file changed)" });
      }
    }
  }
  return diff;
};
