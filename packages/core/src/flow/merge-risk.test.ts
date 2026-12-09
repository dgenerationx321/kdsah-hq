import { describe, expect, it } from "vitest";
import { mergeRisks } from "./merge-risk.js";

/** OQ-37, ADR 0086: what Autopilot leaves to the user. */
const risks = (paths: string[], truncated = false) =>
  mergeRisks(
    paths.map((path) => ({ path })),
    truncated,
  ).map((r) => r.risk);

describe("Autopilot merge risks", () => {
  it("lets ordinary code, tests, docs and build files through", () => {
    expect(
      risks([
        "src/app.ts",
        "src/list/Todo.tsx",
        "README.md",
        "test/a.test.ts",
        "Dockerfile",
        "Makefile",
        "vite.config.ts",
        "docs/guide.md",
      ]),
    ).toEqual([]);
  });

  it("holds secrets and keys by the guards' own lists, wherever they are", () => {
    for (const p of [
      ".env",
      "config/.env.production",
      "certs/server.pem",
      "deploy/id_ed25519",
      "aws/credentials",
      ".npmrc",
      ".git-credentials",
      "auth.json",
      ".pgpass",
      "infra/.ssh/config",
      "home/.aws/config",
    ]) {
      expect(risks([p]), p).toContain("secrets");
    }
    expect(
      risks([".env.example", "src/environment.ts", "docs/keys.md", "src/secretary.ts"]),
    ).toEqual([]);
  });

  it("holds agent and HQ control files", () => {
    for (const p of [
      ".claude/settings.json",
      ".codex/config.toml",
      ".agents/x.md",
      ".mcp.json",
      ".kdsah-hq-role.md",
    ]) {
      expect(risks([p]), p).toContain("agent-config");
    }
    expect(risks([".kdsah-hq/project.json", ".kdsah-hq/roles/qa.yaml"])).toEqual(["hq-config"]);
    // MCP files are read wherever they are.
    expect(risks(["apps/web/.mcp.json"])).toContain("agent-config");
  });

  it("holds CI, git hooks and files that run by themselves, also by a bare name and in any case", () => {
    for (const p of [
      ".github/workflows/ci.yml",
      ".GitHub/workflows/ci.yml",
      ".github",
      ".gitlab-ci.yml",
      ".circleci/config.yml",
      "Jenkinsfile",
      ".husky/pre-commit",
      ".husky",
      "packages/web/.husky/pre-commit",
      ".gitattributes",
      ".travis.yml",
      "bitbucket-pipelines.yml",
      ".vscode/tasks.json",
      ".devcontainer/devcontainer.json",
      ".envrc",
      ".pre-commit-config.yaml",
      "lefthook.yml",
      "CODEOWNERS",
      "docs/CODEOWNERS",
      "./.github/workflows/x.yml",
    ]) {
      expect(risks([p]), p).toContain("ci");
    }
  });

  it("holds dependency manifests and lockfiles (install scripts run at install)", () => {
    for (const p of [
      "package.json",
      "apps/web/package.json",
      "pnpm-lock.yaml",
      "yarn.lock",
      "requirements.txt",
      "Cargo.lock",
      "go.mod",
    ]) {
      expect(risks([p]), p).toEqual(["install"]);
    }
  });

  it("holds a diff HQ could not see whole, and names the first path of each reason", () => {
    expect(risks(["src/a.ts"], true)).toEqual(["incomplete"]);
    expect(
      mergeRisks(
        [{ path: "src/a.ts" }, { path: ".env" }, { path: ".github/x.yml" }, { path: ".env.local" }],
        false,
      ),
    ).toEqual([
      { risk: "secrets", path: ".env" },
      { risk: "ci", path: ".github/x.yml" },
    ]);
  });

  it("counts a rename by its old path too", () => {
    expect(
      mergeRisks([{ path: "ci.yml", previousPath: ".github/workflows/ci.yml" }], false),
    ).toEqual([{ risk: "ci", path: ".github/workflows/ci.yml" }]);
  });
});
