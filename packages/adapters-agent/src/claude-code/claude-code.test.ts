import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AgentIdSchema, type Agent } from "@kdsah-hq/shared";
import { bridgeConfigPath, hookBridgeBin, writeBridgeConfig } from "../bridge/config.js";
import {
  CLAUDE_MCP,
  CLAUDE_SETTINGS,
  claudeSettings,
  createClaudeCodeAdapter,
  FIRST_PROMPT,
} from "./adapter.js";
import { isClaudeAuthError, isClaudeRateLimited, nextWallClock } from "./signals.js";
import { parseClaudeUsage } from "./usage.js";

/** Contract tests against fixtures shaped like Claude Code's documented formats (OQ-10). */

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const signals = JSON.parse(readFileSync(join(FIXTURES, "signals.json"), "utf8")) as {
  auth: string[];
  notAuth: string[];
  rateLimitEpoch: string;
  rateLimitWallClock: string;
  rateLimitPlain: string;
  rateLimitNoTime: string;
};
const payloads = JSON.parse(readFileSync(join(FIXTURES, "hook-payloads.json"), "utf8")) as Record<
  string,
  Record<string, unknown>
>;

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-claude-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

const TOKEN = "t".repeat(43);
const agent = {
  id: AgentIdSchema.parse("meera"),
  name: "Meera",
  modelTier: "large",
} as unknown as Agent;

describe("Claude Code configuration (ADR 0015)", () => {
  it("writes hooks, Team MCP and bridge settings into .git/kdsah-hq only, owner-only", async () => {
    const workspace = tempDir();
    const adapter = createClaudeCodeAdapter({
      hqUrl: () => "http://127.0.0.1:7420",
      tokenFor: () => TOKEN,
      nodePath: "/usr/bin/node",
      bridgePath: "/opt/hq/hook-bridge.js",
    });
    await adapter.writeConfig(agent, workspace);
    const settings = JSON.parse(readFileSync(join(workspace, CLAUDE_SETTINGS), "utf8")) as {
      hooks: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]>;
    };
    expect(Object.keys(settings.hooks)).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "Notification",
      "Stop",
      "SessionEnd",
    ]);
    expect(settings.hooks.PreToolUse?.[0]?.matcher).toBe("*");
    expect(settings.hooks.Stop?.[0]?.matcher).toBeUndefined();
    expect(settings.hooks.PreToolUse?.[0]?.hooks[0]?.command).toBe(
      `'/usr/bin/node' '/opt/hq/hook-bridge.js' '${bridgeConfigPath(workspace).replaceAll("\\", "/")}' PreToolUse`,
    );
    const mcp = readFileSync(join(workspace, CLAUDE_MCP), "utf8");
    expect(JSON.parse(mcp)).toEqual({
      mcpServers: {
        "kdsah-hq": {
          type: "http",
          url: "http://127.0.0.1:7420/mcp",
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      },
    });
    expect(readFileSync(join(workspace, CLAUDE_SETTINGS), "utf8")).not.toContain(TOKEN);
    if (process.platform !== "win32") {
      for (const file of [CLAUDE_SETTINGS, CLAUDE_MCP, ".git/kdsah-hq/agent.json"]) {
        expect(statSync(join(workspace, file)).mode & 0o777).toBe(0o600);
      }
    }
    expect(adapter.generatedFiles).toEqual([]); // nothing in the worktree
  });

  it("launches claude with HQ's settings, only HQ's MCP server, the tier's model and a first prompt", () => {
    const adapter = createClaudeCodeAdapter({ hqUrl: () => "", tokenFor: () => TOKEN });
    expect(adapter.launchCommand(agent)).toEqual([
      "claude",
      "--settings",
      CLAUDE_SETTINGS,
      "--mcp-config",
      CLAUDE_MCP,
      "--strict-mcp-config",
      "--model",
      "opus",
      FIRST_PROMPT,
    ]);
  });

  it("builds one bridge command per hook", () => {
    const settings = claudeSettings((hook) => `bridge ${hook}`) as {
      hooks: Record<string, unknown[]>;
    };
    expect(Object.keys(settings.hooks)).toHaveLength(7);
  });
});

describe("Claude Code usage (§1.14)", () => {
  it("takes one entry per message — the last line of a streamed response — and resumes by offset", () => {
    const transcript = join(FIXTURES, "transcript.jsonl");
    const { usage, nextOffset } = parseClaudeUsage(transcript, 0);
    expect(usage).toEqual([
      {
        model: "claude-sonnet-4-5",
        inputTokens: 12,
        outputTokens: 87,
        cacheRead: 0,
        cacheWrite: 2048,
      },
      {
        model: "claude-sonnet-4-5",
        inputTokens: 4,
        outputTokens: 40,
        cacheRead: 2048,
        cacheWrite: 120,
      },
    ]);
    expect(nextOffset).toBe(statSync(transcript).size);
    expect(parseClaudeUsage(transcript, nextOffset).usage).toEqual([]);
  });

  it("leaves a partial last line for the next read", () => {
    const dir = tempDir();
    const file = join(dir, "t.jsonl");
    const line = readFileSync(join(FIXTURES, "transcript.jsonl"), "utf8").split("\n")[5] ?? "";
    writeFileSync(file, `${line}\n${line.slice(0, 40)}`);
    const first = parseClaudeUsage(file, 0);
    expect(first.usage).toHaveLength(1);
    expect(first.nextOffset).toBe(Buffer.byteLength(`${line}\n`));
  });
});

describe("Claude Code signals", () => {
  it("recognises sign-in problems, and nothing else", () => {
    for (const text of signals.auth) expect(isClaudeAuthError(text)).toBe(true);
    for (const text of signals.notAuth) expect(isClaudeAuthError(text)).toBe(false);
    expect(
      isClaudeAuthError({
        hook: "Notification",
        agentId: agent.id,
        payload: { message: signals.auth[0] },
      }),
    ).toBe(true);
  });

  it("reads rate limits and their reset times", () => {
    expect(isClaudeRateLimited(signals.rateLimitEpoch)).toEqual({
      resetAt: new Date(1764669600 * 1000).toISOString(),
    });
    const now = () => new Date("2026-12-02T06:00:00Z"); // 11:30 in Kolkata
    expect(isClaudeRateLimited(signals.rateLimitWallClock, now)).toEqual({
      resetAt: "2026-12-02T09:30:00.000Z", // 3pm IST
    });
    expect(isClaudeRateLimited(signals.rateLimitPlain, now)).toEqual({
      resetAt: "2026-12-02T22:30:00.000Z", // 5:30pm New York (EST)
    });
    expect(isClaudeRateLimited(signals.rateLimitNoTime)).toEqual({});
    expect(isClaudeRateLimited(payloads.Notification?.message as string)).toBeNull();
  });

  it("rolls a reset time already past today over to tomorrow", () => {
    expect(nextWallClock(new Date("2026-12-02T12:00:00Z"), 15, 0, "Asia/Kolkata")).toBe(
      "2026-12-03T09:30:00.000Z",
    );
  });
});

describe("hook bridge", () => {
  const stub = async (respond: (path: string, body: string, auth: string) => [number, unknown]) => {
    const seen: { path: string; body: string; auth: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        const entry = { path: req.url ?? "", body, auth: req.headers.authorization ?? "" };
        seen.push(entry);
        const [status, reply] = respond(entry.path, body, entry.auth);
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    return { url: `http://127.0.0.1:${String(port)}`, seen };
  };

  const runBridge = (
    configPath: string,
    hook: string,
    input: unknown,
    env: Record<string, string> = {},
  ): Promise<{ code: number; stdout: string }> =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [hookBridgeBin(), configPath, hook], {
        env: { ...process.env, ...env },
      });
      let stdout = "";
      child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
      child.on("close", (code) => {
        resolve({ code: code ?? 1, stdout });
      });
      child.stdin.end(JSON.stringify(input));
    });

  it("forwards the payload with the agent's token and prints HQ's decision", async () => {
    const decision = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "no",
      },
    };
    const hq = await stub(() => [200, decision]);
    const workspace = tempDir();
    const config = writeBridgeConfig(workspace, { hqUrl: hq.url, agentId: "meera", token: TOKEN });
    const result = await runBridge(config, "PreToolUse", payloads.PreToolUse);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(decision);
    expect(hq.seen[0]?.path).toBe("/hooks/meera/PreToolUse");
    expect(hq.seen[0]?.auth).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(hq.seen[0]?.body ?? "{}")).toEqual(payloads.PreToolUse);
  });

  it("denies tool use when HQ cannot be reached, and lets other hooks pass", async () => {
    const workspace = tempDir();
    const config = writeBridgeConfig(workspace, {
      hqUrl: "http://127.0.0.1:9",
      agentId: "meera",
      token: TOKEN,
    });
    const pre = await runBridge(config, "PreToolUse", payloads.PreToolUse);
    expect(JSON.parse(pre.stdout)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    const stop = await runBridge(config, "Stop", payloads.Stop);
    expect(stop.code).toBe(0);
    expect(stop.stdout).toBe("");
  });

  it("adds the role and the resume prompt to SessionStart", async () => {
    const hq = await stub(() => [200, {}]);
    const workspace = tempDir();
    writeFileSync(join(workspace, ".kdsah-hq-role.md"), "# Meera — the role\n");
    const config = writeBridgeConfig(workspace, { hqUrl: hq.url, agentId: "meera", token: TOKEN });
    const result = await runBridge(
      config,
      "SessionStart",
      { ...payloads.SessionStart, cwd: workspace },
      { HQ_RESUME_PROMPT: "Continue M1-T03" },
    );
    const output = JSON.parse(result.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(output.hookSpecificOutput.additionalContext).toContain("# Meera — the role");
    expect(output.hookSpecificOutput.additionalContext).toContain("Continue M1-T03");
  });

  it("refuses tool use when its settings are damaged", async () => {
    const workspace = tempDir();
    writeFileSync(join(workspace, "bad.json"), "{");
    const result = await runBridge(join(workspace, "bad.json"), "PreToolUse", {});
    expect(result.stdout).toContain('"permissionDecision":"deny"');
  });
});
