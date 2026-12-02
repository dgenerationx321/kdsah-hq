import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { StackManifest } from "@kdsah-hq/core";
import type { StackEntry } from "@kdsah-hq/shared";

/** The package files and lockfiles stack detection reads (§1.10, ADR 0028 §8). */
export const MANIFEST_FILES = [
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "composer.json",
  "composer.lock",
  "requirements.txt",
  "go.mod",
] as const;

/** Lockfiles can be large; anything bigger than this is skipped with a warning. */
const MAX_BYTES = 32 * 1024 * 1024;

type Packages = Record<string, { declared?: string; locked?: string }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const declare = (packages: Packages, name: string, range: unknown): void => {
  if (typeof range !== "string" || name === "") return;
  packages[name] = { ...packages[name], declared: range };
};

const lock = (packages: Packages, name: string, version: unknown): void => {
  if (typeof version !== "string" || name === "") return;
  // pnpm adds peer info: `15.1.4(react@19.0.0)`.
  const clean = version.replace(/\(.*$/u, "").trim();
  if (clean === "" || packages[name]?.locked !== undefined) return;
  packages[name] = { ...packages[name], locked: clean };
};

/** Python package names compare case-insensitively with `-`, `_` and `.` alike (PEP 503). */
const pythonName = (name: string): string => name.toLowerCase().replaceAll(/[-_.]+/gu, "-");

const readers: Record<(typeof MANIFEST_FILES)[number], (text: string, packages: Packages) => void> =
  {
    "package.json": (text, packages) => {
      const json: unknown = JSON.parse(text);
      if (!isRecord(json)) return;
      for (const field of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        const deps = json[field];
        if (isRecord(deps))
          for (const [name, range] of Object.entries(deps)) declare(packages, name, range);
      }
    },
    "package-lock.json": (text, packages) => {
      const json: unknown = JSON.parse(text);
      if (!isRecord(json)) return;
      if (isRecord(json.packages)) {
        for (const [path, info] of Object.entries(json.packages)) {
          // Top-level installs only: `node_modules/<name>`, not nested copies.
          const match = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/u.exec(path);
          if (match?.[1] !== undefined && isRecord(info)) lock(packages, match[1], info.version);
        }
      } else if (isRecord(json.dependencies)) {
        for (const [name, info] of Object.entries(json.dependencies)) {
          if (isRecord(info)) lock(packages, name, info.version);
        }
      }
    },
    "pnpm-lock.yaml": (text, packages) => {
      const doc: unknown = parseYaml(text);
      if (!isRecord(doc)) return;
      // v6+: importers["."]; older single-project files list dependencies at the top level.
      const root =
        isRecord(doc.importers) && isRecord(doc.importers["."]) ? doc.importers["."] : doc;
      for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
        const deps = root[field];
        if (!isRecord(deps)) continue;
        for (const [name, info] of Object.entries(deps)) {
          lock(packages, name, isRecord(info) ? info.version : info);
        }
      }
    },
    "yarn.lock": (text, packages) => {
      // Classic: `"next@^15.0.0", next@^15.1.0:` then `  version "15.1.4"`.
      // Berry: `"next@npm:^15.0.0":` then `  version: 15.1.4`.
      // A name can appear in several blocks (one per resolved version, sorted by spec): the version
      // that counts is the block whose specs include the range package.json declares.
      const blocks = new Map<string, { ranges: string[]; version: string }[]>();
      let specs: { name: string; range: string }[] = [];
      for (const line of text.replaceAll("\r\n", "\n").split("\n")) {
        if (line.startsWith("#") || line.trim() === "") continue;
        if (!line.startsWith(" ")) {
          specs = line
            .replace(/:$/u, "")
            .split(",")
            .map((spec) => spec.trim().replaceAll('"', ""))
            .flatMap((spec) => {
              const at = spec.indexOf("@", 1);
              if (at < 1) return [];
              return [{ name: spec.slice(0, at), range: spec.slice(at + 1).replace(/^npm:/u, "") }];
            });
          continue;
        }
        const version = /^\s+version:?\s+"?([^"\s]+)"?/u.exec(line)?.[1];
        if (version === undefined) continue;
        for (const { name, range } of specs) {
          const list = blocks.get(name) ?? [];
          const block = list.find((b) => b.version === version);
          if (block === undefined) list.push({ ranges: [range], version });
          else block.ranges.push(range);
          blocks.set(name, list);
        }
        specs = [];
      }
      for (const [name, list] of blocks) {
        const declared = packages[name]?.declared;
        const match =
          list.find((b) => declared !== undefined && b.ranges.includes(declared)) ??
          (list.length === 1 ? list[0] : undefined);
        if (match !== undefined) lock(packages, name, match.version);
      }
    },
    "composer.json": (text, packages) => {
      const json: unknown = JSON.parse(text);
      if (!isRecord(json)) return;
      for (const field of ["require", "require-dev"]) {
        const deps = json[field];
        if (!isRecord(deps)) continue;
        for (const [name, range] of Object.entries(deps)) {
          if (name.includes("/")) declare(packages, name.toLowerCase(), range); // not php or ext-*
        }
      }
    },
    "composer.lock": (text, packages) => {
      const json: unknown = JSON.parse(text);
      if (!isRecord(json)) return;
      for (const field of ["packages", "packages-dev"]) {
        const list = json[field];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (isRecord(item) && typeof item.name === "string") {
            lock(packages, item.name.toLowerCase(), item.version);
          }
        }
      }
    },
    "requirements.txt": (text, packages) => {
      for (const raw of text.replaceAll("\r\n", "\n").split("\n")) {
        const line = raw.replace(/\s+#.*$/u, "").trim();
        if (line === "" || line.startsWith("#") || line.startsWith("-")) continue;
        const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/u.exec(line);
        if (match?.[1] === undefined) continue;
        const name = pythonName(match[1]);
        const spec = (match[2] ?? "").replace(/;.*$/u, "").trim();
        const pinned = /^===?\s*([^\s,]+)$/u.exec(spec)?.[1];
        if (pinned !== undefined) lock(packages, name, pinned);
        else declare(packages, name, spec === "" ? "*" : spec);
      }
    },
    "go.mod": (text, packages) => {
      let block = false;
      for (const raw of text.replaceAll("\r\n", "\n").split("\n")) {
        const line = raw.replace(/\/\/.*$/u, "").trim();
        if (line.startsWith("require (")) block = true;
        else if (block && line === ")") block = false;
        else {
          const spec = block ? line : /^require\s+(.+)$/u.exec(line)?.[1];
          const match = spec === undefined ? null : /^(\S+)\s+(v\S+)$/u.exec(spec);
          if (match?.[1] !== undefined) lock(packages, match[1], match[2]);
        }
      }
    },
  };

export interface ManifestRead {
  manifest: StackManifest;
  /** Files that could not be read or parsed (detection continues without them). */
  warnings: string[];
}

/**
 * What a repository's package files declare and lock (pure parsing over the files that exist): names
 * with ranges and exact versions, and which of the registry entries' detection files exist.
 */
export const readStackManifest = (root: string, entries: readonly StackEntry[]): ManifestRead => {
  const packages: Packages = {};
  const warnings: string[] = [];
  for (const file of MANIFEST_FILES) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    try {
      if (statSync(path).size > MAX_BYTES) {
        warnings.push(`${file} is larger than 32 MB and was not read`);
        continue;
      }
      readers[file](readFileSync(path, "utf8"), packages);
    } catch (error) {
      warnings.push(
        `${file} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const files = new Set(
    entries.flatMap((e) => e.detect.files).filter((f) => existsSync(join(root, f))),
  );
  return { manifest: { packages, files }, warnings };
};

/** A cheap fingerprint of the package files (sizes and change times), to know when to read again. */
export const manifestSignature = (root: string, entries: readonly StackEntry[]): string =>
  [...MANIFEST_FILES, ...entries.flatMap((e) => e.detect.files)]
    .map((file) => {
      try {
        const s = statSync(join(root, file));
        return `${file}:${String(s.size)}:${String(s.mtimeMs)}`;
      } catch {
        return `${file}:-`;
      }
    })
    .join("|");
