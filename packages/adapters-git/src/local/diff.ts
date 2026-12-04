import type { PrDiffFile } from "@kdsah-hq/shared";

const STATUS: Readonly<Record<string, PrDiffFile["status"] | undefined>> = {
  A: "added",
  C: "added",
  D: "removed",
  R: "renamed",
  M: "modified",
  T: "modified",
};

/**
 * Builds the files of a diff from three outputs of the same `git diff -M <base> <head>`: `--name-status
 * -z`, `--numstat -z` and the plain patch. git lists files in the same order in each, so they are joined
 * by position. A binary file has no counts (`-`) and no hunks: it is listed with zeros and no patch.
 */
export const parseGitDiff = (nameStatus: string, numstat: string, patch: string): PrDiffFile[] => {
  // --name-status -z: "M\0path\0", "R087\0old\0new\0".
  const names = nameStatus.split("\0");
  const entries: {
    status: PrDiffFile["status"];
    path: string;
    previousPath?: string;
    /** A type change (file ↔ symlink): git prints its patch as two sections, a removal and an add. */
    typeChange?: true;
  }[] = [];
  for (let i = 0; i < names.length;) {
    const code = names[i] ?? "";
    if (code === "") break;
    const letter = code.charAt(0);
    if (letter === "R" || letter === "C") {
      const from = names[i + 1] ?? "";
      const to = names[i + 2] ?? "";
      entries.push({
        status: STATUS[letter] ?? "modified",
        path: to,
        ...(letter === "R" ? { previousPath: from } : {}),
      });
      i += 3;
    } else {
      entries.push({
        status: STATUS[letter] ?? "modified",
        path: names[i + 1] ?? "",
        ...(letter === "T" ? { typeChange: true as const } : {}),
      });
      i += 2;
    }
  }
  // --numstat -z: "3\t1\tpath\0", or for a rename "3\t1\t\0old\0new\0"; binary: "-\t-\t…".
  const counts: { additions: number; deletions: number }[] = [];
  const stats = numstat.split("\0");
  for (let i = 0; i < stats.length;) {
    const line = stats[i] ?? "";
    if (line === "") break;
    const [added = "0", deleted = "0", path = ""] = line.split("\t");
    counts.push({
      additions: added === "-" ? 0 : Number(added),
      deletions: deleted === "-" ? 0 : Number(deleted),
    });
    i += path === "" ? 3 : 1;
  }
  // The patch: one section per file, each starting with "diff --git"; hunks from the first "@@".
  const sections = patch.split(/^(?=diff --git )/mu).filter((s) => s.startsWith("diff --git "));
  let next = 0;
  return entries.map(({ typeChange, ...entry }, index) => {
    // A type change takes two sections; every later file still gets its own.
    const taken = sections.slice(next, next + (typeChange === true ? 2 : 1));
    next += taken.length;
    const hunks = taken
      .map((section) => {
        const at = section.search(/^@@/mu);
        return at === -1 ? "" : section.slice(at).replace(/\n$/u, "");
      })
      .filter((h) => h !== "");
    return {
      ...entry,
      ...(counts[index] ?? { additions: 0, deletions: 0 }),
      ...(hunks.length === 0 ? {} : { patch: hunks.join("\n") }),
    };
  });
};
