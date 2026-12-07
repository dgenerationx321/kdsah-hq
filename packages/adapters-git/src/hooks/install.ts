import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { HqError } from "@kdsah-hq/shared";
import { runGit } from "../git/run.js";
import type { HookConfig } from "./config.js";

export const HOOK_NAMES = ["pre-push", "pre-commit", "commit-msg"] as const;

/** The built hook runner (`dist/hooks/runner.js`). */
export const gitHookRunner = (): string => {
  try {
    return createRequire(import.meta.url).resolve("@kdsah-hq/adapters-git/git-hook");
  } catch (cause) {
    throw new HqError("INTERNAL", "The git hook runner has not been built yet", {
      cause,
      fix: "Run: pnpm build",
    });
  }
};

/** POSIX single-quoting, with forward slashes (Git for Windows' sh reads `C:/…` paths). */
const shQuote = (path: string): string =>
  `'${path.replaceAll("\\", "/").replaceAll("'", `'\\''`)}'`;

/** HQ's commit identity for an agent (§1.11): `Meera (KDSah-HQ)`; the address never routes mail. */
export const agentIdentity = (input: {
  agentId: string;
  agentName: string;
  projectId: string;
}) => ({
  name: `${input.agentName} (KDSah-HQ)`,
  email: `${input.agentId}+${input.projectId}@kdsah-hq.invalid`,
});

/**
 * Installs HQ's git hooks in an agent clone (§2.6) — rewritten on every start, so an edit never sticks:
 * the settings file, one `#!/bin/sh` shim per hook that runs the hook runner with this Node, and the
 * clone's local git settings.
 *
 * - `core.hooksPath` points at the clone's own hooks folder: a global `core.hooksPath` in the user's
 *   `~/.gitconfig` would otherwise silence them.
 * - The author identity is HQ's for this agent; signing is off, so the user's signing key is never used.
 */
export const installGitHooks = async (input: {
  workspace: string;
  config: Omit<HookConfig, "version">;
  nodePath?: string;
  runnerPath?: string;
  /**
   * An agent inside an sbx VM (ADR 0072): the shims run the VM's client of HQ's git hooks, which has
   * the checks run on the host; every path is as the VM sees it.
   */
  vm?: {
    hqUrl: string;
    agentId: string;
    /** The token file, the client script and the hooks folder, as VM paths. */
    tokenFile: string;
    script: string;
    hooksPath: string;
  };
}): Promise<void> => {
  const gitDir = join(input.workspace, ".git");
  const hooksDir = join(gitDir, "hooks");
  const configDir = join(gitDir, "kdsah-hq");
  mkdirSync(hooksDir, { recursive: true });
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const config: HookConfig = { version: 1, ...input.config };
  writeFileSync(join(configDir, "hooks.json"), `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });
  const node = shQuote(input.nodePath ?? process.execPath);
  const runner = shQuote(input.runnerPath ?? gitHookRunner());
  const vm = input.vm;
  const command =
    vm === undefined
      ? `${node} ${runner}`
      : `python3 -I ${shQuote(vm.script)} ${shQuote(vm.hqUrl)} ${shQuote(vm.agentId)} ${shQuote(vm.tokenFile)}`;
  for (const hook of HOOK_NAMES) {
    const path = join(hooksDir, hook);
    writeFileSync(
      path,
      `#!/bin/sh\n# Written by KDSah-HQ on every agent start; edits are overwritten.\nexec ${command} ${hook} "$@"\n`,
      { mode: 0o755 },
    );
    chmodSync(path, 0o755); // an existing file keeps its old mode otherwise
  }
  const settings: [string, string][] = [
    ["core.hooksPath", vm?.hooksPath ?? hooksDir.replaceAll("\\", "/")],
    ["user.name", config.authorName],
    ["user.email", config.authorEmail],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ];
  for (const [key, value] of settings) {
    await runGit(["config", "--local", key, value], { cwd: input.workspace });
  }
};
