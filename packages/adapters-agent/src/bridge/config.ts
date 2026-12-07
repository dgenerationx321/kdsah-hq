import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HqError } from "@kdsah-hq/shared";

/** HQ's private folder inside a clone's git dir: never part of the worktree, never tracked. */
export const hqGitDir = (workspace: string): string => join(workspace, ".git", "kdsah-hq");

/** `.git/kdsah-hq/agent.json`: the agent's token for the hook bridge (`{ version: 1, token }`). */
export const tokenFilePath = (workspace: string): string => join(hqGitDir(workspace), "agent.json");

/** Writes a file only its owner can read (the agent's token is in it). */
export const writePrivate = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600); // an existing file keeps its old mode otherwise
};

export const writeTokenFile = (workspace: string, token: string): string => {
  const path = tokenFilePath(workspace);
  writePrivate(path, `${JSON.stringify({ version: 1, token }, null, 2)}\n`);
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

/**
 * The shell command a CLI runs for one hook. For `PreToolUse` a failure of the bridge process itself
 * (node moved, bridge missing, crash) becomes exit 2 — "block" — because the CLIs treat any other
 * failure as non-blocking and would run the tool unguarded. Other hooks keep their exit code: exit 2
 * would mean "keep going" for Stop and "erase the prompt" for UserPromptSubmit.
 */
export const bridgeCommand = (input: {
  nodePath: string;
  bridgePath: string;
  hqUrl: string;
  agentId: string;
  tokenFile: string;
  hook: string;
}): string => {
  const command = [input.nodePath, input.bridgePath, input.hqUrl, input.agentId, input.tokenFile]
    .map(shQuote)
    .join(" ");
  return input.hook === "PreToolUse"
    ? `${command} PreToolUse || { echo "KDSah-HQ: the hook bridge failed, so the tool was blocked" >&2; exit 2; }`
    : `${command} ${input.hook}`;
};

/** The built Team MCP proxy (`dist/bridge/mcp-proxy.js`, ADR 0016). */
export const mcpProxyBin = (): string => {
  try {
    return createRequire(import.meta.url).resolve("@kdsah-hq/adapters-agent/mcp-proxy");
  } catch (cause) {
    throw new HqError("INTERNAL", "The Team MCP proxy has not been built yet", {
      cause,
      fix: "Run: pnpm build",
    });
  }
};

/** The built git credential helper (`dist/bridge/git-credential.js`, ADR 0018). */
export const gitCredentialBin = (): string => {
  try {
    return createRequire(import.meta.url).resolve("@kdsah-hq/adapters-agent/git-credential");
  } catch (cause) {
    throw new HqError("INTERNAL", "The git credential helper has not been built yet", {
      cause,
      fix: "Run: pnpm build",
    });
  }
};

/** Where an sbx agent's copy of the hook bridge lives (the workspace is mounted into the VM). */
export const VM_BRIDGE = join(".git", "kdsah-hq", "bin", "hook-bridge.mjs");
/** The Python 3 copy, for a VM image without Node (ADR 0069). */
export const VM_BRIDGE_PY = join(".git", "kdsah-hq", "bin", "hook-bridge.py");
/** The launcher the hook command runs in the VM: Node if present, else Python 3 (ADR 0069). */
export const VM_LAUNCHER = join(".git", "kdsah-hq", "bin", "hook-bridge.sh");
/** The git hooks' client in the VM: the checks run on the host (ADR 0072). */
export const VM_GIT_HOOK = join(".git", "kdsah-hq", "bin", "git-hook.py");

/** The package's files that run inside a VM (`vm/`), next to `src/` and `dist/`. */
const vmFile = (name: string): string =>
  fileURLToPath(new URL(`../../vm/${name}`, import.meta.url));

/**
 * A host path as the sbx VM sees it (ADR 0069): sbx mounts a Windows folder `D:/a/b` at `/d/a/b`;
 * on macOS and Linux the path is the same.
 */
export const vmPath = (hostPath: string, platform: NodeJS.Platform = process.platform): string => {
  if (platform !== "win32") return hostPath;
  const slashed = hostPath.replaceAll("\\", "/");
  const drive = /^([A-Za-z]):\/(.*)$/u.exec(slashed);
  return drive === null ? slashed : `/${(drive[1] ?? "").toLowerCase()}/${drive[2] ?? ""}`;
};

/**
 * The inverse of `vmPath` (ADR 0069): a path an sbx agent reports (its cwd, a file it names) as the
 * Windows host sees it — `/d/a/b` becomes `D:\a\b`. Anything else (a VM-only path such as `/tmp`, a
 * relative path) is returned as it is; on macOS and Linux every path is the same.
 */
export const hostPathFromVm = (
  path: string,
  platform: NodeJS.Platform = process.platform,
): string => {
  if (platform !== "win32") return path;
  const drive = /^\/([A-Za-z])(\/.*)?$/u.exec(path);
  if (drive === null) return path;
  return `${(drive[1] ?? "").toUpperCase()}:${(drive[2] ?? "/").replaceAll("/", "\\")}`;
};

/**
 * For an agent that runs inside an sbx VM (ADR 0019, ADR 0069): HQ's install paths do not exist there,
 * so the dependency-free hook bridge (its Node and Python 3 copies) and a launcher are copied into the
 * clone's git dir. Returns how the hook command runs it, with paths as the VM sees them.
 */
export const copyBridgeInto = (
  workspace: string,
  bridgePath: string,
  platform: NodeJS.Platform = process.platform,
): { nodePath: string; bridgePath: string } => {
  const target = join(workspace, VM_BRIDGE);
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  copyFileSync(bridgePath, target);
  // Always LF: the VM's sh refuses a launcher with CRLF line ends (a Windows checkout could have them).
  const lf = (name: string, to: string): void => {
    writeFileSync(to, readFileSync(vmFile(name), "utf8").replaceAll("\r\n", "\n"));
  };
  lf("hook-bridge.py", join(workspace, VM_BRIDGE_PY));
  lf("hook-bridge.sh", join(workspace, VM_LAUNCHER));
  lf("git-hook.py", join(workspace, VM_GIT_HOOK));
  return { nodePath: "sh", bridgePath: vmPath(join(workspace, VM_LAUNCHER), platform) };
};
