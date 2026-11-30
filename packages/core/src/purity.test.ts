import { ESLint } from "eslint";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "../../..");
const fixture = (name: string): string => resolve(repoRoot, "packages/core/test-fixtures", name);

// Lints a fixture with the repo's real eslint.config.js, so removing a rule there fails this test.
const ruleIdsFor = async (name: string): Promise<string[]> => {
  const eslint = new ESLint({ cwd: repoRoot, ignore: false });
  const [result] = await eslint.lintFiles([fixture(name)]);
  if (result === undefined) throw new Error(`no lint result for ${name}`);
  return result.messages.map((m) => m.ruleId ?? `fatal: ${m.message}`);
};

// The first lint starts the TypeScript project service, which takes several seconds on CI runners.
describe("core purity lint rules", { timeout: 60_000 }, () => {
  it("rejects node:fs imports in core", async () => {
    expect(await ruleIdsFor("impure-fs.ts")).toContain("no-restricted-imports");
  });

  it("rejects timers in core", async () => {
    expect(await ruleIdsFor("impure-timer.ts")).toContain("no-restricted-globals");
  });

  it("rejects default exports", async () => {
    expect(await ruleIdsFor("default-export.ts")).toContain("import-x/no-default-export");
  });

  it("rejects explicit any", async () => {
    expect(await ruleIdsFor("explicit-any.ts")).toContain("@typescript-eslint/no-explicit-any");
  });

  it("accepts pure code", async () => {
    expect(await ruleIdsFor("pure.ts")).toEqual([]);
  });
});
