import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectJson } from "@kdsah-hq/shared";

/** The checks in the order they run (§2.5: lint, typecheck, test, build). */
export const CHECK_NAMES = ["lint", "typecheck", "test", "build"] as const;
export type CheckName = (typeof CHECK_NAMES)[number] | "install";

export interface CheckCommand {
  name: CheckName;
  command: string;
  /** Where the command came from, for the report. */
  from: "project.json" | "package.json";
}

type PackageManager = "pnpm" | "yarn" | "npm";

/** The package manager a Node repository uses, by its lockfile; undefined without one. */
const packageManager = (clone: string): { pm: PackageManager; berry: boolean } | undefined => {
  if (existsSync(join(clone, "pnpm-lock.yaml"))) return { pm: "pnpm", berry: false };
  if (existsSync(join(clone, "yarn.lock"))) {
    // Yarn 2+ writes `__metadata:` at the top of its lockfile; classic yarn does not.
    const berry = readFileSync(join(clone, "yarn.lock"), "utf8").includes("__metadata:");
    return { pm: "yarn", berry };
  }
  if (existsSync(join(clone, "package-lock.json"))) return { pm: "npm", berry: false };
  return undefined;
};

const scriptsOf = (clone: string): Record<string, unknown> => {
  try {
    const json: unknown = JSON.parse(readFileSync(join(clone, "package.json"), "utf8"));
    if (typeof json === "object" && json !== null && "scripts" in json) {
      const scripts = json.scripts;
      if (typeof scripts === "object" && scripts !== null)
        return scripts as Record<string, unknown>;
    }
  } catch {
    // no package.json, or one that is not JSON: nothing to detect
  }
  return {};
};

/**
 * What a checks run executes (ADR 0029 §2): each of lint, typecheck, test and build from `project.json`
 * (the user's checkout — a PR cannot change it), else a `package.json` script of that name in the PR,
 * run with the lockfile's package manager; with a lockfile, its frozen install first.
 */
export const checkCommands = (
  config: Pick<ProjectJson, "checks"> | undefined,
  clone: string,
): CheckCommand[] => {
  const found = packageManager(clone);
  const scripts = scriptsOf(clone);
  const commands: CheckCommand[] = [];
  for (const name of CHECK_NAMES) {
    const configured = config?.checks[name];
    if (configured !== undefined) {
      commands.push({ name, command: configured, from: "project.json" });
    } else if (typeof scripts[name] === "string") {
      commands.push({ name, command: `${found?.pm ?? "npm"} run ${name}`, from: "package.json" });
    }
  }
  if (commands.length === 0 || found === undefined) return commands;
  const install =
    found.pm === "pnpm"
      ? "pnpm install --frozen-lockfile"
      : found.pm === "yarn"
        ? found.berry
          ? "yarn install --immutable"
          : "yarn install --frozen-lockfile"
        : "npm ci";
  return [{ name: "install", command: install, from: "package.json" }, ...commands];
};
