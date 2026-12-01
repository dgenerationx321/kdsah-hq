import { evaluatePreToolUse, type GuardContext } from "./rules.js";
import { normaliseToolCall } from "./tool-call.js";

/** The agent context the guard tests share (a Linux workspace, Lite mode, task M2-T07). Test-only. */

export const HOME = "/home/kumar";
export const WS = `${HOME}/.kdsah-hq/projects/shop-7f3a2c/agents/meera`;

export const ctx = (overrides: Partial<GuardContext> = {}): GuardContext => ({
  role: "frontend-dev",
  sandbox: "lite",
  workspace: WS,
  cwd: WS,
  paths: { home: HOME, windows: false, caseInsensitive: false },
  hqHome: `${HOME}/.kdsah-hq`,
  tempDirs: ["/tmp"],
  daemonPort: 7420,
  git: { defaultBranch: "main", currentBranch: "meera/M2-T07-cart", upstream: "meera/M2-T07-cart" },
  task: { id: "M2-T07", files: ["src/app/cart/**", "src/lib/cart.ts"], shared: ["package.json"] },
  lockedByOthers: [],
  allowedDomains: ["registry.npmjs.org", "github.com", "anthropic.com"],
  ...overrides,
});

export const WIN_WS = "c:/Users/k/.kdsah-hq/p/agents/m";
export const win = (overrides: Partial<GuardContext> = {}): Partial<GuardContext> => ({
  workspace: WIN_WS,
  cwd: WIN_WS,
  paths: { home: "c:/Users/k", windows: true, caseInsensitive: true },
  hqHome: "c:/Users/k/.kdsah-hq",
  tempDirs: ["c:/Users/k/AppData/Local/Temp", "/tmp"],
  ...overrides,
});

export const decide = (tool: string, input: unknown, overrides: Partial<GuardContext> = {}) =>
  evaluatePreToolUse(ctx(overrides), normaliseToolCall(tool, input));
export const rule = (tool: string, input: unknown, overrides: Partial<GuardContext> = {}) => {
  const d = decide(tool, input, overrides);
  return d.decision === "allow" ? "allow" : d.rule;
};
export const bash = (command: string, overrides: Partial<GuardContext> = {}) =>
  rule("Bash", { command }, overrides);
