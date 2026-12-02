export const PACKAGE_NAME = "@kdsah-hq/adapters-agent";
export {
  agentEnvironment,
  assertWakeNudge,
  createDefaultSessionHost,
  createPtySessionHost,
  createTmuxSessionHost,
  tmuxSocketFor,
} from "./session/index.js";
export {
  CLAUDE_MCP,
  CLAUDE_SETTINGS,
  createClaudeCodeAdapter,
  FIRST_PROMPT,
  MCP_SERVER,
  type ClaudeCodeAdapterOptions,
} from "./claude-code/adapter.js";
export { bridgeCommand, hookBridgeBin, tokenFilePath, writeTokenFile } from "./bridge/config.js";
