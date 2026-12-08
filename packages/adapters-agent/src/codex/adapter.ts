import { join } from "node:path";
import { HqError, type Agent, type AgentAdapter, type ModelTier } from "@kdsah-hq/shared";
import {
  bridgeCommand,
  copyBridgeInto,
  hookBridgeBin,
  hqGitDir,
  mcpProxyBin,
  tokenFilePath,
  VM_LAUNCHER,
  vmPath,
  writePrivate,
  writeTokenFile,
} from "../bridge/config.js";
import { isCodexAuthError, isCodexRateLimited } from "./signals.js";
import { override, type TomlValue } from "./toml.js";
import { parseCodexUsage } from "./usage.js";

/** The Team MCP server's name in Codex. */
export const CODEX_MCP_SERVER = "kdsah-hq";

/** HQ's hooks that Codex has (it has no Notification hook; permission prompts are off). */
export const CODEX_HOOKS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
  "SessionEnd",
] as const;
const TOOL_HOOKS = new Set<string>(["PreToolUse", "PostToolUse"]);

export const CODEX_FIRST_PROMPT =
  "You are an agent of the KDSah-HQ team. Follow the role in your session context: call get_my_task (Team MCP) and work on your task.";

/** The Windows hook shim, relative to the workspace (the session's working folder). */
export const CODEX_WINDOWS_SHIM = ".git\\kdsah-hq\\codex-hook.cmd";
const TOKEN_FILE_RELATIVE = ".git\\kdsah-hq\\agent.json";

export interface CodexAdapterOptions {
  /** HQ's URL as this agent reaches it (127.0.0.1 locally; host.docker.internal from an sbx VM). */
  hqUrl: (agent: Agent) => string;
  tokenFor: (agentId: string) => string;
  /** The Codex binary (default `codex` on PATH); never a `.cmd`/`.bat` shim on Windows. */
  binary?: string;
  /** Model per tier; without one, Codex's own default model is used (model names change often). */
  models?: Partial<Record<ModelTier, string>>;
  nodePath?: string;
  bridgePath?: string;
  proxyPath?: string;
  /** Where the agent's workspace is (the token file lives in its git dir). */
  workspaceOf: (agentId: string) => string;
}

/** A path inside a batch file: quoted, with `%` doubled so cmd does not expand it. */
const batchQuote = (path: string): string => `"${path.replaceAll("%", "%%")}"`;

/**
 * The Windows hook shim: cmd may strip or mangle quotes in a hook command line, so the command Codex
 * runs has none (`.git\kdsah-hq\codex-hook.cmd <url> <agent> <token file> <Hook>`), and the quoted node
 * and bridge paths live in this file. A failing bridge becomes exit 2 for PreToolUse (block).
 */
export const codexWindowsShim = (nodePath: string, bridgePath: string): string =>
  [
    "@echo off",
    `${batchQuote(nodePath)} ${batchQuote(bridgePath)} %*`,
    'if errorlevel 1 if /i "%~4"=="PreToolUse" (echo KDSah-HQ: the hook bridge failed, so the tool was blocked 1>&2& exit /b 2)',
    "exit /b %errorlevel%",
    "",
  ].join("\r\n");

/**
 * The Codex adapter (§1.6, §2.2, ADR 0016). Everything is passed as `-c` overrides: Codex reads config
 * files only from `CODEX_HOME` (the user's login) and trusted project `.codex/` folders, and HQ writes
 * neither. The Team MCP server is a stdio proxy that reads the agent's token from its owner-only file.
 */
export const createCodexAdapter = (options: CodexAdapterOptions): AgentAdapter => {
  const nodePath = (): string => options.nodePath ?? process.execPath;

  const overrides = (agent: Agent): string[] => {
    const hqUrl = options.hqUrl(agent).replace(/\/+$/u, "");
    const workspace = options.workspaceOf(agent.id);
    // Inside an sbx VM (Linux) HQ's install paths do not exist: the bridge copy runs through its
    // launcher (Node or Python 3), with every path as the VM sees it (ADR 0069).
    const sbx = agent.sandboxMode === "sbx";
    const tokenFile = sbx ? vmPath(tokenFilePath(workspace)) : tokenFilePath(workspace);
    const hookNode = sbx ? "sh" : nodePath();
    const bridgePath = sbx
      ? vmPath(join(workspace, VM_LAUNCHER))
      : (options.bridgePath ?? hookBridgeBin());
    const hooks = CODEX_HOOKS.flatMap((hook) => {
      const input = { nodePath: hookNode, bridgePath, hqUrl, agentId: agent.id, tokenFile, hook };
      const entry: Record<string, TomlValue> = {
        hooks: [
          {
            type: "command",
            command: bridgeCommand(input),
            ...(sbx
              ? {}
              : {
                  commandWindows: `${CODEX_WINDOWS_SHIM} ${hqUrl} ${agent.id} ${TOKEN_FILE_RELATIVE} ${hook}`,
                }),
            // SessionEnd runs while Codex shuts down: never hold it up for long.
            timeout: hook === "SessionEnd" ? 5 : 60,
          },
        ],
      };
      if (TOOL_HOOKS.has(hook)) entry.matcher = "*";
      return override(["hooks", hook], [entry]);
    });
    // In sbx the VM cannot start HQ's proxy; Codex talks HTTP MCP with the token from the sandbox's
    // env file (ADR 0019). Locally the stdio proxy keeps the token out of every environment.
    const mcp = override(
      ["mcp_servers", CODEX_MCP_SERVER],
      sbx
        ? {
            url: `${hqUrl}/mcp`,
            bearer_token_env_var: "HQ_AGENT_TOKEN",
            required: true,
            startup_timeout_sec: 20,
            tool_timeout_sec: 120,
          }
        : {
            command: nodePath(),
            args: [options.proxyPath ?? mcpProxyBin(), hqUrl, tokenFile],
            required: true,
            startup_timeout_sec: 20,
            tool_timeout_sec: 120,
          },
    );
    // A user's `features.hooks = false` must not switch HQ's hooks (the guard) off.
    return [...override(["features", "hooks"], true), ...mcp, ...hooks];
  };

  return {
    id: "codex",
    generatedFiles: [],
    skillsDir: ".agents/skills",

    launchCommand: (agent) => {
      const binary = options.binary ?? "codex";
      if (/\.(?:cmd|bat)$/iu.test(binary)) {
        // cmd.exe would re-parse the -c values (quotes, |, &, %): launch the native codex.exe.
        throw new HqError(
          "VALIDATION_FAILED",
          `Codex must be started from codex.exe, not ${binary}`,
          {
            fix: "Point HQ at the codex.exe the Codex package ships (vendor folder of the npm package).",
          },
        );
      }
      const model = options.models?.[agent.modelTier ?? "medium"];
      return [
        binary,
        ...overrides(agent),
        "--dangerously-bypass-hook-trust",
        "--sandbox",
        "danger-full-access",
        "--ask-for-approval",
        "never",
        ...(model === undefined ? [] : ["--model", model]),
        CODEX_FIRST_PROMPT,
      ];
    },

    writeConfig: (agent, workspace) => {
      writeTokenFile(workspace, options.tokenFor(agent.id));
      if (agent.sandboxMode === "sbx")
        copyBridgeInto(workspace, options.bridgePath ?? hookBridgeBin());
      writePrivate(
        join(hqGitDir(workspace), "codex-hook.cmd"),
        codexWindowsShim(nodePath(), options.bridgePath ?? hookBridgeBin()),
      );
      return Promise.resolve();
    },

    parseUsage: parseCodexUsage,
    isAuthError: isCodexAuthError,
    isRateLimited: (signal) => isCodexRateLimited(signal),
    limitsInOutput: true,
  };
};
