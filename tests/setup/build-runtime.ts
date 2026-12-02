import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Some tests run built scripts as real processes (the git hook runner, the fake agent, the test daemon). Build them once
 * before the tests, so a fresh clone or an edited runner never tests stale or missing code.
 */
export function setup(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const tsc = createRequire(join(root, "package.json")).resolve("typescript/bin/tsc");
  execFileSync(
    process.execPath,
    [tsc, "-b", "packages/adapters-git", "packages/adapters-agent", "packages/daemon"],
    {
      cwd: root,
      stdio: "inherit",
    },
  );
}
