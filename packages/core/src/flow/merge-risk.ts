import { isSecretRepoPath, PROTECTED } from "../guards/checks.js";

/**
 * Whether Autopilot may merge a PR by itself (OQ-37, ADR 0086): a PR that passed every check and gate
 * is merged without the user unless it touches what only the user should let in:
 * - secrets and keys, by the guards' own lists;
 * - agent and HQ control files (`.claude/`, `.codex/`, `.agents/`, `.mcp.json`, the role file, and
 *   `.kdsah-hq/`: settings, budgets, roles), which the guards already keep agents from editing;
 * - CI, git hooks and files that run by themselves in a checkout or an editor;
 * - dependency manifests and lockfiles (install scripts and package sources run at install).
 * A diff HQ could not see whole is held too. A path matches by its name as well (a symlink named
 * `.github` stands for the folder). Pure: the daemon passes the PR's files.
 */

export type MergeRisk = "secrets" | "agent-config" | "hq-config" | "ci" | "install" | "incomplete";

/** Folders (and their bare names) and files that run on their own: CI, hooks, editor and shell. */
const AUTO_RUN_DIRS = [
  ".github",
  ".gitlab",
  ".circleci",
  ".buildkite",
  ".husky",
  ".githooks",
  ".devcontainer",
  ".vscode",
  ".idea",
];
const AUTO_RUN_FILES = new Set([
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
  "jenkinsfile",
  ".travis.yml",
  "bitbucket-pipelines.yml",
  ".drone.yml",
  "appveyor.yml",
  "cloudbuild.yaml",
  ".gitattributes",
  ".gitmodules",
  ".envrc",
  "lefthook.yml",
  ".lefthook.yml",
  ".pre-commit-config.yaml",
  "codeowners",
]);
/** Manifests and lockfiles: what they install, and its scripts, run at the next install. */
const INSTALL_FILES = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  ".yarnrc",
  ".yarnrc.yml",
  "bun.lockb",
  "bun.lock",
  "requirements.txt",
  "pyproject.toml",
  "poetry.lock",
  "pipfile",
  "pipfile.lock",
  "setup.py",
  "setup.cfg",
  "uv.lock",
  "cargo.toml",
  "cargo.lock",
  "go.mod",
  "go.sum",
  "gemfile",
  "gemfile.lock",
  "composer.json",
  "composer.lock",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  ".pnpmfile.cjs",
  "gradlew",
  "gradlew.bat",
  "mvnw",
  "mvnw.cmd",
  "build.rs",
]);
/** Folders whose files run at install or build: Yarn's own release and plugins, build tool wrappers. */
const INSTALL_DIRS = [".yarn/releases/", ".yarn/plugins/", "gradle/wrapper/", ".mvn/"];

const segments = (path: string): string[] => path.toLowerCase().split("/");

const RULES: readonly {
  risk: Exclude<MergeRisk, "incomplete">;
  test: (path: string) => boolean;
}[] = [
  { risk: "secrets", test: (p) => isSecretRepoPath(p) },
  { risk: "hq-config", test: (p) => segments(p)[0] === ".kdsah-hq" },
  {
    risk: "agent-config",
    test: (p) => {
      const first = segments(p)[0] ?? "";
      const name = segments(p).at(-1) ?? "";
      // MCP and role files are read wherever they are; the folders count at the root.
      return (
        (first !== ".kdsah-hq" && first !== ".git" && PROTECTED.includes(first)) ||
        name === ".mcp.json" ||
        name === ".kdsah-hq-role.md"
      );
    },
  },
  {
    risk: "ci",
    test: (p) => {
      const parts = segments(p);
      const name = parts.at(-1) ?? "";
      return (
        AUTO_RUN_DIRS.includes(parts[0] ?? "") ||
        parts.includes(".husky") ||
        parts.includes(".githooks") ||
        AUTO_RUN_FILES.has(name) ||
        parts[0] === ".git" ||
        (parts.length === 2 && parts[0] === "docs" && name === "codeowners")
      );
    },
  },
  {
    risk: "install",
    test: (p) => {
      const lower = p.toLowerCase();
      const name = segments(p).at(-1) ?? "";
      return (
        INSTALL_FILES.has(name) ||
        /^requirements[-_.].*\.txt$/u.test(name) ||
        INSTALL_DIRS.some((d) => lower.startsWith(d) || lower.includes(`/${d}`))
      );
    },
  },
];

/**
 * Why Autopilot must leave this PR to the user, with the first path that showed each reason; empty when
 * it may merge. Renames count by both their old and new path.
 */
export const mergeRisks = (
  files: readonly { path: string; previousPath?: string }[],
  truncated: boolean,
): { risk: MergeRisk; path?: string }[] => {
  const paths = files.flatMap((f) =>
    f.previousPath === undefined ? [f.path] : [f.path, f.previousPath],
  );
  const out: { risk: MergeRisk; path?: string }[] = [];
  for (const rule of RULES) {
    const hit = paths.find((p) => rule.test(p.replace(/^\.\//u, "")));
    if (hit !== undefined) out.push({ risk: rule.risk, path: hit });
  }
  if (truncated) out.push({ risk: "incomplete" });
  return out;
};
