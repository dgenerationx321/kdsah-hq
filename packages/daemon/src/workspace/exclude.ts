import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BEGIN = "# >>> kdsah-hq generated files (rewritten on every agent start)";
const END = "# <<< kdsah-hq";

/**
 * Lists every generated file in `.git/info/exclude` (§2.6) inside one marked block, replaced on every
 * start; lines outside the block (the user's or another tool's) are kept as they are.
 */
export const writeExcludeBlock = (workspace: string, paths: readonly string[]): void => {
  const dir = join(workspace, ".git", "info");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "exclude");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = current.split(/\r?\n/u);
  const kept: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (line === BEGIN) inside = true;
    else if (line === END) inside = false;
    else if (!inside) kept.push(line);
  }
  const outside = kept.join("\n").replace(/\n+$/u, "");
  const unique = [...new Set(paths.map((p) => `/${p.replace(/^\/+/u, "")}`))];
  const block = [BEGIN, ...unique, END].join("\n");
  writeFileSync(file, `${outside === "" ? "" : `${outside}\n`}${block}\n`);
};
