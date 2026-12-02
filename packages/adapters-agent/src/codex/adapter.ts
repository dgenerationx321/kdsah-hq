import type { Agent, AgentAdapter, ModelTier } from "@kdsah-hq/shared";
import {
  bridgeCommand,
  bridgeCommandWindows,
  hookBridgeBin,
  mcpProxyBin,
  tokenFilePath,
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

export interface CodexAdapterOptions {
  hqUrl: () => string;
  tokenFor: (agentId: string) => string;
  /** The Codex binary (default `codex` on PATH). */
  binary?: string;
  /** Model per tier; without one, Codex's own default model is used (model names change often). */
  models?: Partial<Record<ModelTier, string>>;
  nodePath?: string;
  bridgePath?: string;
  proxyPath?: string;
  /** Where the agent's workspace is (the token file lives in its git dir). */
  workspaceOf: (agentId: string) => string;
}

/**
 * The Codex adapter (§1.6, §2.2, ADR 0016). Everything is passed as `-c` overrides: Codex reads config
 * files only from `CODEX_HOME` (the user's login) and trusted project `.codex/` folders, and HQ writes
 * neither. The Team MCP server is a stdio proxy that reads the agent's token from its owner-only file.
 */
export const createCodexAdapter = (options: CodexAdapterOptions): AgentAdapter => {
  const nodePath = (): string => options.nodePath ?? process.execPath;

  const overrides = (agent: Agent): string[] => {
    const hqUrl = options.hqUrl();
    const tokenFile = tokenFilePath(options.workspaceOf(agent.id));
    const bridgePath = options.bridgePath ?? hookBridgeBin();
    const hooks = CODEX_HOOKS.flatMap((hook) => {
      const input = { nodePath: nodePath(), bridgePath, hqUrl, agentId: agent.id, tokenFile, hook };
      const entry: Record<string, TomlValue> = {
        hooks: [
          {
            type: "command",
            command: bridgeCommand(input),
            commandWindows: bridgeCommandWindows(input),
            timeout: 60,
          },
        ],
      };
      if (TOOL_HOOKS.has(hook)) entry.matcher = "*";
      return override(["hooks", hook], [entry]);
    });
    const mcp = override(["mcp_servers", CODEX_MCP_SERVER], {
      command: nodePath(),
      args: [options.proxyPath ?? mcpProxyBin(), hqUrl, tokenFile],
      startup_timeout_sec: 20,
      tool_timeout_sec: 120,
    });
    return [...mcp, ...hooks];
  };

  return {
    id: "codex",
    generatedFiles: [],

    launchCommand: (agent) => {
      const model = options.models?.[agent.modelTier ?? "medium"];
      return [
        options.binary ?? "codex",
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
      return Promise.resolve();
    },

    parseUsage: parseCodexUsage,
    isAuthError: isCodexAuthError,
    isRateLimited: (signal) => isCodexRateLimited(signal),
  };
};
