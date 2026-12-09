import { describe, expect, it } from "vitest";
import { mergeRisks } from "./merge-risk.js";

/** OQ-37, ADR 0086: what Autopilot leaves to the user. */
const risks = (paths: string[], truncated = false) =>
  mergeRisks(
    paths.map((path) => ({ path })),
    truncated,
  ).map((r) => r.risk);

describe("Autopilot merge risks", () => {
  it("lets ordinary code, tests and docs through", () => {
    expect(
      risks(["src/app.ts", "src/list/Todo.tsx", "README.md", "package.json", "test/a.test.ts"]),
    ).toEqual([]);
  });

  it("holds secrets and keys, wherever they are", () => {
    for (const p of [
      ".env",
      "config/.env.production",
      "certs/server.pem",
      "deploy/id_ed25519",
      "aws/credentials",
      ".npmrc",
      "secrets.json",
    ]) {
      expect(risks([p]), p).toEqual(["secrets"]);
    }
    expect(risks(["src/environment.ts", "docs/keys.md", "src/secretary.ts"])).toEqual([]);
  });

  it("holds CI, git hooks and git settings", () => {
    for (const p of [
      ".github/workflows/ci.yml",
      ".gitlab-ci.yml",
      ".circleci/config.yml",
      "Jenkinsfile",
      ".husky/pre-commit",
      ".gitattributes",
    ]) {
      expect(risks([p]), p).toEqual(["ci"]);
    }
  });

  it("holds HQ's own settings, budgets and roles", () => {
    expect(risks([".kdsah-hq/project.json", ".kdsah-hq/roles/qa.yaml"])).toEqual(["hq-config"]);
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
