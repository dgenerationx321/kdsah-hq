import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { readJsonLines } from "../usage/jsonl.js";
import {
  HqError,
  type Agent,
  type AgentAdapter,
  type HookEvent,
  type Usage,
} from "@kdsah-hq/shared";
import {
  FAKE_DIR,
  FakeScriptSchema,
  type FakeAgentConfig,
  type FakeScriptInput,
} from "./script.js";

export interface FakeAgentAdapterOptions {
  /** The daemon's base URL, e.g. http://127.0.0.1:7420 (read at config time: ports can change). */
  hqUrl: () => string;
  /** The agent's current token (minted by HQ on hire and on every restart). */
  tokenFor: (agentId: string) => string;
  scriptFor: (agent: Agent) => FakeScriptInput;
  provider: { kind: "local"; bare: string };
  defaultBranch?: string;
}

/** The compiled fake agent entry point (`dist/fake/bin.js`). */
export const fakeAgentBin = (): string => {
  try {
    return createRequire(import.meta.url).resolve("@kdsah-hq/adapters-agent/fake-bin");
  } catch (cause) {
    throw new HqError("INTERNAL", "The fake agent has not been built yet", {
      cause,
      fix: "Run: pnpm build",
    });
  }
};

const AUTH_MARKER = "FAKE_AUTH_ERROR";
const RATE_LIMIT_MARKER = /FAKE_RATE_LIMIT(?: reset=(\S+))?/;

const signalText = (signal: HookEvent | string): string =>
  typeof signal === "string" ? signal : JSON.stringify(signal.payload);

/**
 * `AgentAdapter` for the scripted fake agent (ADR 0001, tests only). Its workspace files mirror a real
 * CLI's: connection details and the agent's own token in a git-excluded config file (like `.mcp.json`
 * and `.claude/settings.local.json`), never in the environment or command line.
 */
export const createFakeAgentAdapter = (options: FakeAgentAdapterOptions): AgentAdapter => ({
  id: "fake",

  generatedFiles: [`${FAKE_DIR}/`],
  skillsDir: ".agents/skills",
  launchCommand: () => [process.execPath, fakeAgentBin()],

  writeConfig: (agent, workspace) => {
    const dir = join(workspace, FAKE_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const base = options.hqUrl();
    const config: FakeAgentConfig = {
      version: 1,
      agentId: agent.id,
      agentName: agent.name,
      hooksBase: `${base}/hooks/${agent.id}/`,
      mcpUrl: `${base}/mcp`,
      token: options.tokenFor(agent.id),
      provider: options.provider,
      defaultBranch: options.defaultBranch ?? "main",
    };
    // Regenerated on every start (§2.6), so a rotated token always replaces the old one.
    writeFileSync(join(dir, "config.json"), `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
    });
    const script = FakeScriptSchema.parse(options.scriptFor(agent));
    writeFileSync(join(dir, "script.json"), `${JSON.stringify(script, null, 2)}\n`);
    // §2.6: every generated file is listed in .git/info/exclude.
    const exclude = join(workspace, ".git", "info", "exclude");
    const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!current.split(/\r?\n/).includes(`${FAKE_DIR}/`)) {
      mkdirSync(join(workspace, ".git", "info"), { recursive: true });
      appendFileSync(
        exclude,
        `${current === "" || current.endsWith("\n") ? "" : "\n"}${FAKE_DIR}/\n`,
      );
    }
    return Promise.resolve();
  },

  parseUsage: (transcriptPath, sinceOffset) => {
    const { lines, nextOffset } = readJsonLines(transcriptPath, sinceOffset);
    const usage: Usage[] = [];
    for (const { value: raw } of lines) {
      if (typeof raw !== "object" || raw === null) continue;
      const value = raw as Record<string, unknown>;
      if (value.type !== "usage" || typeof value.model !== "string") continue;
      usage.push({
        model: value.model,
        inputTokens: Number(value.inputTokens ?? 0),
        outputTokens: Number(value.outputTokens ?? 0),
        cacheRead: Number(value.cacheRead ?? 0),
        cacheWrite: Number(value.cacheWrite ?? 0),
      });
    }
    return { usage, nextOffset };
  },

  isAuthError: (signal) => signalText(signal).includes(AUTH_MARKER),

  limitsInOutput: true,
  isRateLimited: (signal) => {
    const match = RATE_LIMIT_MARKER.exec(signalText(signal));
    if (match === null) return null;
    return match[1] === undefined ? {} : { resetAt: match[1] };
  },
});
