import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AgentIdSchema, type Agent } from "@kdsah-hq/shared";
import { tokenFilePath } from "../bridge/config.js";
import { CODEX_FIRST_PROMPT, createCodexAdapter } from "./adapter.js";
import { isCodexAuthError, isCodexRateLimited } from "./signals.js";
import { tomlInline } from "./toml.js";
import { parseCodexUsage } from "./usage.js";

/** Contract tests against fixtures shaped like Codex's documented formats (OQ-10, ADR 0016). */

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const signals = JSON.parse(readFileSync(join(FIXTURES, "signals.json"), "utf8")) as {
  auth: string[];
  notAuth: string[];
  limitIn: string;
  limitAt: string;
  limitPlain: string;
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const workspace = () => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-codex-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

const TOKEN = "c".repeat(43);
const agent = {
  id: AgentIdSchema.parse("ravi"),
  name: "Ravi",
  modelTier: "large",
} as unknown as Agent;

const adapterFor = (ws: string, models?: Record<string, string>) =>
  createCodexAdapter({
    hqUrl: () => "http://127.0.0.1:7420",
    tokenFor: () => TOKEN,
    nodePath: "/usr/bin/node",
    bridgePath: "/opt/hq/hook-bridge.js",
    proxyPath: "/opt/hq/mcp-proxy.js",
    workspaceOf: () => ws,
    ...(models === undefined ? {} : { models }),
  });

describe("Codex launch (ADR 0016)", () => {
  it("passes HQ's MCP proxy and hooks as overrides, with no token anywhere on the command line", () => {
    const ws = workspace();
    const command = adapterFor(ws).launchCommand(agent);
    expect(command[0]).toBe("codex");
    expect(command.join(" ")).not.toContain(TOKEN);
    const values = command.filter((_, i) => command[i - 1] === "-c");
    const mcp = values.find((v) => v.startsWith("mcp_servers.kdsah-hq="));
    expect(mcp).toBe(
      `mcp_servers.kdsah-hq={ command = "/usr/bin/node", args = ["/opt/hq/mcp-proxy.js", "http://127.0.0.1:7420", ${JSON.stringify(tokenFilePath(ws))}], startup_timeout_sec = 20, tool_timeout_sec = 120 }`,
    );
    const hooks = values.filter((v) => v.startsWith("hooks."));
    expect(hooks.map((v) => v.slice(0, v.indexOf("=")))).toEqual([
      "hooks.SessionStart",
      "hooks.UserPromptSubmit",
      "hooks.PreToolUse",
      "hooks.PostToolUse",
      "hooks.Stop",
      "hooks.SessionEnd",
    ]);
    const pre = hooks.find((v) => v.startsWith("hooks.PreToolUse=")) ?? "";
    expect(pre).toContain('matcher = "*"');
    expect(pre).toContain("exit 2"); // a failing bridge blocks the tool (both shells)
    expect(pre).toContain("commandWindows");
    expect(command.slice(-6)).toEqual([
      "--dangerously-bypass-hook-trust",
      "--sandbox",
      "danger-full-access",
      "--ask-for-approval",
      "never",
      CODEX_FIRST_PROMPT,
    ]);
    expect(command).not.toContain("--model");
    expect(adapterFor(ws, { large: "gpt-5.1-codex-max" }).launchCommand(agent)).toContain(
      "gpt-5.1-codex-max",
    );
  });

  it("writes only the token file, owner-only, inside the git dir", async () => {
    const ws = workspace();
    const adapter = adapterFor(ws);
    await adapter.writeConfig(agent, ws);
    expect(JSON.parse(readFileSync(tokenFilePath(ws), "utf8"))).toEqual({
      version: 1,
      token: TOKEN,
    });
    if (process.platform !== "win32") expect(statSync(tokenFilePath(ws)).mode & 0o777).toBe(0o600);
    expect(adapter.generatedFiles).toEqual([]);
  });

  it("writes inline TOML that escapes like TOML basic strings", () => {
    expect(tomlInline({ a: 'say "hi"\n', "odd key": [1, true] })).toBe(
      '{ a = "say \\"hi\\"\\n", "odd key" = [1, true] }',
    );
  });
});

describe("Codex usage", () => {
  it("counts each token_count once, splits cached input, and resumes by offset", () => {
    const file = join(FIXTURES, "rollout.jsonl");
    const { usage, nextOffset } = parseCodexUsage(file, 0);
    expect(usage).toEqual([
      {
        model: "gpt-5.1-codex",
        inputTokens: 2000,
        outputTokens: 300,
        cacheRead: 6000,
        cacheWrite: 0,
      },
      {
        model: "gpt-5.1-codex",
        inputTokens: 1000,
        outputTokens: 200,
        cacheRead: 8000,
        cacheWrite: 0,
      },
    ]);
    expect(nextOffset).toBe(statSync(file).size);
    expect(parseCodexUsage(file, nextOffset).usage).toEqual([]);
  });
});

describe("Codex signals", () => {
  it("recognises sign-in problems in Codex's own words only", () => {
    for (const text of signals.auth) expect(isCodexAuthError(text)).toBe(true);
    for (const text of signals.notAuth) expect(isCodexAuthError(text)).toBe(false);
  });

  it("reads usage limits and when they reset", () => {
    const now = () => new Date("2026-12-02T06:00:00Z");
    expect(isCodexRateLimited(signals.limitIn, now)).toEqual({
      resetAt: "2026-12-02T08:15:00.000Z",
    });
    expect(isCodexRateLimited(signals.limitAt, now)?.resetAt).toMatch(/^2026-12-0[23]T/u);
    expect(isCodexRateLimited(signals.limitPlain, now)).toEqual({});
    expect(isCodexRateLimited("Handled 429 in the retry helper", now)).toBeNull();
  });
});
