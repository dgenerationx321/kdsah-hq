import { join } from "node:path";
import { HOOK_NAMES, type Agent, type AgentAdapter, type ModelTier } from "@kdsah-hq/shared";
import {
  bridgeCommand,
  copyBridgeInto,
  vmPath,
  hookBridgeBin,
  writePrivate,
  writeTokenFile,
} from "../bridge/config.js";
import { isClaudeAuthError, isClaudeRateLimited } from "./signals.js";
import { parseClaudeUsage } from "./usage.js";

/** Where the adapter's files live, relative to the workspace (the session's working folder). */
export const CLAUDE_SETTINGS = ".git/kdsah-hq/claude/settings.json";
export const CLAUDE_MCP = ".git/kdsah-hq/claude/mcp.json";
/** The Team MCP server's name in Claude Code (its tools appear as `mcp__kdsah-hq__<tool>`). */
export const MCP_SERVER = "kdsah-hq";

const MODELS: Record<ModelTier, string> = { small: "haiku", medium: "sonnet", large: "opus" };

/** The first prompt: the session starts working instead of waiting for input. */
export const FIRST_PROMPT =
  "You are an agent of the KDSah-HQ team. Follow the role in your session context: call get_my_task (Team MCP) and work on your task.";

/** Hooks that take a tool matcher in Claude Code's settings. */
const TOOL_HOOKS = new Set<string>(["PreToolUse", "PostToolUse"]);

export interface ClaudeCodeAdapterOptions {
  /** The daemon's URL as agents reach it, e.g. `http://127.0.0.1:7420`. */
  /** HQ's URL as this agent reaches it (127.0.0.1 locally; host.docker.internal from an sbx VM). */
  hqUrl: (agent: Agent) => string;
  /** The agent's current token (minted by the supervisor on every start). */
  tokenFor: (agentId: string) => string;
  /** The Claude Code binary (default `claude` on PATH). */
  binary?: string;
  nodePath?: string;
  bridgePath?: string;
  /**
   * Marks (or unmarks) a local agent workspace as trusted in Claude Code's own config, so its first-run
   * trust question never blocks an unattended start (OQ-14, `setClaudeFolderTrust`). Absent: nothing
   * is touched (tests). Not used in sbx, where Claude Code runs in the VM with its own config.
   */
  trustFolder?: (dir: string, trusted: boolean) => void;
  /**
   * Whether Claude Code's config still marks the folder trusted (`undefined`: unknown). Lets HQ see a
   * trust entry lost to another Claude Code session's rewrite (ADR 0075). Absent: never blocked.
   */
  isFolderTrusted?: (dir: string) => boolean | undefined;
}

/**
 * Claude Code's settings: every HQ hook runs the bridge (§1.8). `disableAllHooks: false` because
 * settings passed with --settings outrank the project's: a repo's own `.claude/settings.json` must not
 * switch HQ's hooks off.
 */
export const claudeSettings = (hookCommand: (hook: string) => string): Record<string, unknown> => ({
  disableAllHooks: false,
  hooks: Object.fromEntries(
    HOOK_NAMES.map((hook) => [
      hook,
      [
        {
          ...(TOOL_HOOKS.has(hook) ? { matcher: "*" } : {}),
          hooks: [{ type: "command", command: hookCommand(hook), timeout: 60 }],
        },
      ],
    ]),
  ),
});

/** The Team MCP entry: Streamable HTTP with the agent's own token (identity comes from it, §1.6). */
export const claudeMcpConfig = (hqUrl: string, token: string): Record<string, unknown> => ({
  mcpServers: {
    [MCP_SERVER]: {
      type: "http",
      url: `${hqUrl}/mcp`,
      headers: { Authorization: `Bearer ${token}` },
    },
  },
});

/**
 * The Claude Code adapter (§1.6, §2.2, ADR 0015). Its files live in `.git/kdsah-hq/` — never in the
 * worktree, where a repo may track `.mcp.json` or `.claude/settings*.json` — and are passed on the
 * command line; `--strict-mcp-config` loads only HQ's Team MCP server.
 */
export const createClaudeCodeAdapter = (options: ClaudeCodeAdapterOptions): AgentAdapter => ({
  id: "claude-code",
  generatedFiles: [],
  skillsDir: ".claude/skills",

  launchCommand: (agent: Agent) => [
    options.binary ?? "claude",
    "--settings",
    CLAUDE_SETTINGS,
    "--mcp-config",
    CLAUDE_MCP,
    "--strict-mcp-config",
    "--model",
    MODELS[agent.modelTier ?? "medium"],
    FIRST_PROMPT,
  ],

  writeConfig: (agent, workspace) => {
    const token = options.tokenFor(agent.id);
    const hqUrl = options.hqUrl(agent);
    const tokenFile = writeTokenFile(workspace, token);
    // Inside an sbx VM, HQ's install paths do not exist: a copy of the bridge runs there, with the VM's
    // Node or Python 3, and every path as the VM sees it (ADR 0069).
    const sbx = agent.sandboxMode === "sbx";
    const hostBridge = options.bridgePath ?? hookBridgeBin();
    const runner = sbx
      ? copyBridgeInto(workspace, hostBridge)
      : { nodePath: options.nodePath ?? process.execPath, bridgePath: hostBridge };
    const hookTokenFile = sbx ? vmPath(tokenFile) : tokenFile;
    const settings = claudeSettings((hook) =>
      bridgeCommand({ ...runner, hqUrl, agentId: agent.id, tokenFile: hookTokenFile, hook }),
    );
    writePrivate(join(workspace, CLAUDE_SETTINGS), `${JSON.stringify(settings, null, 2)}\n`);
    writePrivate(
      join(workspace, CLAUDE_MCP),
      `${JSON.stringify(claudeMcpConfig(hqUrl, token), null, 2)}\n`,
    );
    if (!sbx) options.trustFolder?.(workspace, true);
    return Promise.resolve();
  },

  // A local session waiting at Claude Code's trust question: the entry HQ wrote is gone (ADR 0075).
  startBlocked: (agent, workspace) =>
    agent.sandboxMode !== "sbx" && options.isFolderTrusted?.(workspace) === false,

  removeConfig: (agent, workspace) => {
    if (agent.sandboxMode !== "sbx") options.trustFolder?.(workspace, false);
    return Promise.resolve();
  },

  parseUsage: parseClaudeUsage,
  isAuthError: isClaudeAuthError,
  isRateLimited: (signal) => isClaudeRateLimited(signal),
});
