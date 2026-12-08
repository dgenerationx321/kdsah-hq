export const PACKAGE_NAME = "@kdsah-hq/adapters-agent";
export {
  agentEnvironment,
  assertWakeNudge,
  createDefaultSessionHost,
  createPtySessionHost,
  createTmuxSessionHost,
  tmuxSocketFor,
  tmuxVersionOk,
} from "./session/index.js";
export {
  CLAUDE_MCP,
  CLAUDE_SETTINGS,
  createClaudeCodeAdapter,
  FIRST_PROMPT,
  MCP_SERVER,
  type ClaudeCodeAdapterOptions,
} from "./claude-code/adapter.js";
export {
  claudeConfigPath,
  isClaudeFolderTrusted,
  setClaudeFolderTrust,
  trustKey,
} from "./claude-code/trust.js";
export {
  bridgeCommand,
  hookBridgeBin,
  hostPathFromVm,
  tokenFilePath,
  vmPath,
  writeTokenFile,
} from "./bridge/config.js";
export {
  CODEX_FIRST_PROMPT,
  CODEX_HOOKS,
  CODEX_MCP_SERVER,
  createCodexAdapter,
  type CodexAdapterOptions,
} from "./codex/adapter.js";
export { gitCredentialBin, hqGitDir, mcpProxyBin, shQuote, writePrivate } from "./bridge/config.js";
