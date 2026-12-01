import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BEGIN = "# >>> kdsah-hq generated files (rewritten on every agent start)";
const END = "# <<< kdsah-hq";

/** A literal path as a root-anchored gitignore pattern (`*`, `?`, `[`, `!`, `#`, spaces escaped). */
const pattern = (path: string): string => {
  const clean = path.replaceAll("\\", "/").replace(/^\/+/u, "");
  return `/${clean.replace(/[*?[\]!#\\]/gu, (c) => `\\${c}`).replace(/ $/u, "\\ ")}`;
};

/**
 * Lists every generated file in `.git/info/exclude` (§2.6) inside one marked block, replaced on every
 * start; lines outside the block (the user's or another tool's) are kept as they are. A block whose end
 * marker went missing loses only the begin marker line, never the user's lines after it.
 */
export const writeExcludeBlock = (workspace: string, paths: readonly string[]): void => {
  const dir = join(workspace, ".git", "info");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "exclude");
  const lines = (existsSync(file) ? readFileSync(file, "utf8") : "").split(/\r?\n/u);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line !== BEGIN) {
      kept.push(line);
      continue;
    }
    const end = lines.indexOf(END, i + 1);
    if (end !== -1) i = end; // skip the old block
  }
  const outside = kept.join("\n").replace(/\n+$/u, "");
  const block = [BEGIN, ...new Set(paths.map(pattern)), END].join("\n");
  writeFileSync(file, `${outside === "" ? "" : `${outside}\n`}${block}\n`);
};
