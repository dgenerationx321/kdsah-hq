import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { z } from "zod";
import { HqError } from "@kdsah-hq/shared";

/** HQ's private folder inside a clone's git dir: never part of the worktree, never tracked. */
export const hqGitDir = (workspace: string): string => join(workspace, ".git", "kdsah-hq");

/** `.git/kdsah-hq/agent.json`: where the hook bridge sends hooks, and with which token. */
export const BridgeConfigSchema = z.strictObject({
  version: z.literal(1),
  hqUrl: z.url({ protocol: /^https?$/u }),
  agentId: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/u),
  token: z.string().min(20).max(200),
});
export type BridgeConfig = z.infer<typeof BridgeConfigSchema>;

export const bridgeConfigPath = (workspace: string): string =>
  join(hqGitDir(workspace), "agent.json");

/** Writes a file only its owner can read (the agent's token is in it). */
export const writePrivate = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600); // an existing file keeps its old mode otherwise
};

export const writeBridgeConfig = (
  workspace: string,
  config: Omit<BridgeConfig, "version">,
): string => {
  const path = bridgeConfigPath(workspace);
  writePrivate(path, `${JSON.stringify({ version: 1, ...config }, null, 2)}\n`);
  return path;
};

/** The built hook bridge (`dist/bridge/hook-bridge.js`). */
export const hookBridgeBin = (): string => {
  try {
    return createRequire(import.meta.url).resolve("@kdsah-hq/adapters-agent/hook-bridge");
  } catch (cause) {
    throw new HqError("INTERNAL", "The hook bridge has not been built yet", {
      cause,
      fix: "Run: pnpm build",
    });
  }
};

/** POSIX single-quoting with forward slashes: hook commands run in sh (Git Bash on Windows). */
export const shQuote = (text: string): string =>
  `'${text.replaceAll("\\", "/").replaceAll("'", `'\\''`)}'`;

/** The shell command a CLI runs for one hook. */
export const bridgeCommand = (input: {
  nodePath: string;
  bridgePath: string;
  configPath: string;
  hook: string;
}): string =>
  [input.nodePath, input.bridgePath, input.configPath].map(shQuote).join(" ") + ` ${input.hook}`;
