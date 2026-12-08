import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AgentIdSchema, type Agent } from "@kdsah-hq/shared";
import {
  bridgeCommand,
  hookBridgeBin,
  tokenFilePath,
  VM_BRIDGE,
  VM_BRIDGE_PY,
  VM_LAUNCHER,
  vmPath,
  writeTokenFile,
} from "../bridge/config.js";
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
      disableAllHooks: boolean;
      hooks: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]>;
    };
    expect(settings.disableAllHooks).toBe(false); // a repo's settings cannot switch HQ's hooks off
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
      `'/usr/bin/node' '/opt/hq/hook-bridge.js' 'http://127.0.0.1:7420' 'meera' '${tokenFilePath(workspace).replaceAll("\\", "/")}' PreToolUse || { echo "KDSah-HQ: the hook bridge failed, so the tool was blocked" >&2; exit 2; }`,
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

describe("Claude Code in sbx (ADR 0019)", () => {
  it("reaches HQ at the URL given for the agent and runs the bridge copy through the VM launcher (ADR 0069)", async () => {
    const ws = tempDir();
    const bridge = join(ws, "host-bridge.js");
    writeFileSync(bridge, "// bridge");
    const sbxAgent = { ...agent, sandboxMode: "sbx" } as unknown as Agent;
    const adapter = createClaudeCodeAdapter({
      hqUrl: (a) =>
        a.sandboxMode === "sbx" ? "http://host.docker.internal:7420" : "http://127.0.0.1:7420",
      tokenFor: () => TOKEN,
      bridgePath: bridge,
    });
    await adapter.writeConfig(sbxAgent, ws);
    const settings = readFileSync(join(ws, CLAUDE_SETTINGS), "utf8");
    // The launcher picks the VM's Node or Python 3; every path is the VM's view of the mount.
    expect(settings).toContain(`'sh' '${vmPath(join(ws, VM_LAUNCHER))}'`);
    expect(settings).toContain(`'${vmPath(join(ws, ".git", "kdsah-hq", "agent.json"))}'`);
    expect(settings).toContain("host.docker.internal:7420");
    for (const file of [VM_BRIDGE, VM_BRIDGE_PY, VM_LAUNCHER]) {
      expect(existsSync(join(ws, file)), file).toBe(true);
    }
    expect(readFileSync(join(ws, CLAUDE_MCP), "utf8")).toContain(
      "http://host.docker.internal:7420/mcp",
    );
  });

  it("marks a local workspace trusted (OQ-14) and unmarks it on removal; never in sbx", async () => {
    const calls: [string, boolean][] = [];
    const adapter = createClaudeCodeAdapter({
      hqUrl: () => "http://127.0.0.1:7420",
      tokenFor: () => TOKEN,
      bridgePath: "/opt/hq/hook-bridge.js",
      trustFolder: (dir, trusted) => calls.push([dir, trusted]),
    });
    const local = tempDir();
    await adapter.writeConfig({ ...agent, sandboxMode: "lite" } as unknown as Agent, local);
    await adapter.removeConfig?.({ ...agent, sandboxMode: "lite" } as unknown as Agent, local);
    const vm = tempDir();
    const bridge = join(vm, "host-bridge.js");
    writeFileSync(bridge, "// bridge");
    const sbxAdapter = createClaudeCodeAdapter({
      hqUrl: () => "http://host.docker.internal:7420",
      tokenFor: () => TOKEN,
      bridgePath: bridge,
      trustFolder: (dir, trusted) => calls.push([dir, trusted]),
    });
    await sbxAdapter.writeConfig({ ...agent, sandboxMode: "sbx" } as unknown as Agent, vm);
    expect(calls).toEqual([
      [local, true],
      [local, false],
    ]);
  });
});

describe("Claude Code start held by a lost folder trust (ADR 0075)", () => {
  it("is blocked only for a local workspace whose trust is known to be gone", () => {
    const trust = new Map<string, boolean | undefined>();
    const adapter = createClaudeCodeAdapter({
      hqUrl: () => "http://127.0.0.1:7420",
      tokenFor: () => TOKEN,
      isFolderTrusted: (dir) => trust.get(dir),
    });
    const lite = { ...agent, sandboxMode: "lite" } as unknown as Agent;
    const sbx = { ...agent, sandboxMode: "sbx" } as unknown as Agent;
    trust.set("/ws", false);
    expect(adapter.startBlocked?.(lite, "/ws")).toBe(true);
    expect(adapter.startBlocked?.(sbx, "/ws")).toBe(false);
    trust.set("/ws", true);
    expect(adapter.startBlocked?.(lite, "/ws")).toBe(false);
    trust.set("/ws", undefined);
    expect(adapter.startBlocked?.(lite, "/ws")).toBe(false);
    const untold = createClaudeCodeAdapter({
      hqUrl: () => "http://127.0.0.1:7420",
      tokenFor: () => TOKEN,
    });
    expect(untold.startBlocked?.(lite, "/ws")).toBe(false);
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

describe("Claude Code signals — edge cases (review of PR #26)", () => {
  it("does not take an agent's own code or commit messages for sign-in or limit problems", () => {
    expect(isClaudeAuthError("res.status(401).json({ error: 'Not logged in' })")).toBe(false);
    expect(isClaudeAuthError("throw new Error('Invalid API key')")).toBe(false);
    expect(isClaudeRateLimited("Fixed bug in PR #429")).toBeNull();
    expect(isClaudeRateLimited("HTTP 429 handling added to the client")).toBeNull();
  });

  it("reads the newer wording, zones with digits and dated weekly resets", () => {
    const now = () => new Date("2026-12-02T06:00:00Z");
    expect(isClaudeRateLimited("You've hit your limit · resets 7pm (Europe/London)", now)).toEqual({
      resetAt: "2026-12-02T19:00:00.000Z",
    });
    expect(isClaudeRateLimited("5-hour limit reached ∙ resets 3pm (Etc/GMT+5)", now)).toEqual({
      resetAt: "2026-12-02T20:00:00.000Z",
    });
    expect(
      isClaudeRateLimited("Weekly limit reached ∙ resets Dec 6, 1pm (Asia/Kolkata)", now),
    ).toEqual({
      resetAt: "2026-12-06T07:30:00.000Z",
    });
  });

  it("gets the reset right across a daylight-saving change", () => {
    // 00:30 EST on the night clocks spring forward: 3am EDT is 07:00Z, not 08:00Z.
    expect(nextWallClock(new Date("2026-03-08T05:30:00Z"), 3, 0, "America/New_York")).toBe(
      "2026-03-08T07:00:00.000Z",
    );
  });
});

describe("Claude Code usage — edge cases (review of PR #26)", () => {
  const assistant = (id: string, out: number, stop: string | null, model = "claude-sonnet-4-5") =>
    `${JSON.stringify({
      type: "assistant",
      message: {
        id,
        model,
        stop_reason: stop,
        usage: {
          input_tokens: 10,
          output_tokens: out,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    })}\n`;

  it("counts a message whose lines straddle two reads once", () => {
    const file = join(tempDir(), "t.jsonl");
    writeFileSync(file, assistant("m1", 5, null));
    const first = parseClaudeUsage(file, 0);
    expect(first.usage).toEqual([]); // m1 is not finished yet
    expect(first.nextOffset).toBe(0);
    writeFileSync(file, assistant("m1", 5, null) + assistant("m1", 50, "end_turn"));
    const second = parseClaudeUsage(file, first.nextOffset);
    expect(second.usage.map((u) => u.outputTokens)).toEqual([50]);
    expect(parseClaudeUsage(file, second.nextOffset).usage).toEqual([]);
  });

  it("skips synthetic entries and a single line larger than the read window", () => {
    const file = join(tempDir(), "t.jsonl");
    const huge = `${JSON.stringify({ type: "user", message: { content: "x".repeat(5000) } })}\n`;
    writeFileSync(
      file,
      assistant("s", 0, "stop_sequence", "<synthetic>") + huge + assistant("m2", 7, "end_turn"),
    );
    let offset = 0;
    const seen: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const result = parseClaudeUsage(file, offset, 1024);
      seen.push(...result.usage.map((u) => u.outputTokens));
      if (result.nextOffset === offset) break;
      offset = result.nextOffset;
    }
    expect(seen).toEqual([7]);
  });
});

/** A Python 3 on this machine for the VM's bridge copy (ADR 0069), or undefined (the bare-Linux CI image). */
const python3 = ["python3", "python"].find((bin) => {
  const probe = spawnSync(bin, ["-c", "import sys; print(sys.version_info[0])"], {
    encoding: "utf8",
  });
  return probe.status === 0 && probe.stdout.trim() === "3";
});

const BRIDGES: { name: string; command: () => string[] }[] = [
  { name: "node", command: () => [process.execPath, hookBridgeBin()] },
  ...(python3 === undefined
    ? []
    : [
        {
          name: "python3",
          // Isolated mode, as the VM launcher runs it.
          command: () => [
            python3,
            "-I",
            fileURLToPath(new URL("../../vm/hook-bridge.py", import.meta.url)),
          ],
        },
      ]),
];

/** Proxy settings of the machine running the tests never reach the stub HQ on 127.0.0.1. */
const NO_PROXY_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/_proxy$/iu.test(name)),
);

describe.each(BRIDGES)("hook bridge ($name)", ({ command }) => {
  const stub = async (respond: (path: string) => [number, string]) => {
    const seen: { path: string; body: string; auth: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        const entry = { path: req.url ?? "", body, auth: req.headers.authorization ?? "" };
        seen.push(entry);
        const [status, reply] = respond(entry.path);
        res.writeHead(status, { "content-type": "application/json" }).end(reply);
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    return { url: `http://127.0.0.1:${String(port)}`, seen };
  };

  const runBridge = (
    args: { hqUrl: string; agentId?: string; tokenFile: string },
    hook: string,
    input: unknown,
    env: Record<string, string> = {},
  ): Promise<{ code: number; stdout: string }> =>
    new Promise((resolve) => {
      const [bin = "", ...script] = command();
      const child = spawn(
        bin,
        [...script, args.hqUrl, args.agentId ?? "meera", args.tokenFile, hook],
        { env: { ...NO_PROXY_ENV, ...env } },
      );
      let stdout = "";
      child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
      child.on("close", (code) => {
        resolve({ code: code ?? 1, stdout });
      });
      child.stdin.end(JSON.stringify(input));
    });

  const DENY = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "no",
    },
  };

  it("forwards the payload (without the tool response) with the token, and prints HQ's decision", async () => {
    const hq = await stub(() => [200, JSON.stringify(DENY)]);
    const tokenFile = writeTokenFile(tempDir(), TOKEN);
    const result = await runBridge({ hqUrl: `${hq.url}/`, tokenFile }, "PreToolUse", {
      ...payloads.PreToolUse,
      tool_response: { huge: "x".repeat(10) },
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(DENY);
    expect(hq.seen[0]?.path).toBe("/hooks/meera/PreToolUse");
    expect(hq.seen[0]?.auth).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(hq.seen[0]?.body ?? "{}")).toEqual(payloads.PreToolUse);
  });

  it("passes a Stop decision through unchanged", async () => {
    const block = { decision: "block", reason: "You have 1 new message" };
    const hq = await stub(() => [200, JSON.stringify(block)]);
    const tokenFile = writeTokenFile(tempDir(), TOKEN);
    const result = await runBridge({ hqUrl: hq.url, tokenFile }, "Stop", payloads.Stop);
    expect(JSON.parse(result.stdout)).toEqual(block);
  });

  it("denies tool use when HQ is down, refuses, or answers nonsense — other hooks pass", async () => {
    const tokenFile = writeTokenFile(tempDir(), TOKEN);
    const down = await runBridge({ hqUrl: "http://127.0.0.1:9", tokenFile }, "PreToolUse", {});
    expect(JSON.parse(down.stdout)).toMatchObject(DENY_SHAPE);
    const refusing = await stub(() => [401, JSON.stringify({ message: "Unknown agent token" })]);
    const refused = await runBridge({ hqUrl: refusing.url, tokenFile }, "PreToolUse", {});
    expect(refused.stdout).toContain("Unknown agent token");
    const nonsense = await stub(() => [200, "<html>"]);
    const garbled = await runBridge({ hqUrl: nonsense.url, tokenFile }, "PreToolUse", {});
    expect(JSON.parse(garbled.stdout)).toMatchObject(DENY_SHAPE);
    const stop = await runBridge({ hqUrl: "http://127.0.0.1:9", tokenFile }, "Stop", {});
    expect(stop).toEqual({ code: 0, stdout: "" });
  });

  it("adds the role (found next to the token file) and the resume prompt to SessionStart", async () => {
    const hq = await stub(() => [200, "{}"]);
    const workspace = tempDir();
    writeFileSync(join(workspace, ".kdsah-hq-role.md"), "# Meera — the role\n");
    const tokenFile = writeTokenFile(workspace, TOKEN);
    const result = await runBridge(
      { hqUrl: hq.url, tokenFile },
      "SessionStart",
      { ...payloads.SessionStart, cwd: join(workspace, "src") }, // the session cd'ed elsewhere
      { HQ_RESUME_PROMPT: "Continue M1-T03" },
    );
    const output = JSON.parse(result.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(output.hookSpecificOutput.additionalContext).toContain("# Meera — the role");
    expect(output.hookSpecificOutput.additionalContext).toContain("Continue M1-T03");
    // In sbx the prompt arrives base64-encoded (one line per variable in its env file).
    const encoded = await runBridge(
      { hqUrl: hq.url, tokenFile },
      "SessionStart",
      payloads.SessionStart,
      { HQ_RESUME_PROMPT_B64: Buffer.from("Line one\nLine two").toString("base64") },
    );
    expect(encoded.stdout).toContain("Line one\\nLine two");
    // A damaged value never costs the agent its role.
    const damaged = await runBridge(
      { hqUrl: hq.url, tokenFile },
      "SessionStart",
      payloads.SessionStart,
      { HQ_RESUME_PROMPT_B64: "%%%not base64" },
    );
    expect(damaged.stdout).toContain("the role");
  });

  it("refuses tool use when its token file is damaged or the agent id is not valid", async () => {
    const workspace = tempDir();
    writeFileSync(join(workspace, "bad.json"), "{");
    const bad = await runBridge(
      { hqUrl: "http://127.0.0.1:9", tokenFile: join(workspace, "bad.json") },
      "PreToolUse",
      {},
    );
    expect(bad.stdout).toContain('"permissionDecision":"deny"');
    const tokenFile = writeTokenFile(workspace, TOKEN);
    const odd = await runBridge(
      { hqUrl: "http://127.0.0.1:9", agentId: "../x", tokenFile },
      "PreToolUse",
      {},
    );
    expect(odd.stdout).toContain('"permissionDecision":"deny"');
  });

  it.skipIf(spawnSync("sh", ["-c", "exit 0"]).status !== 0)(
    "blocks the tool (exit 2) when the bridge process itself fails",
    () => {
      const command = bridgeCommand({
        nodePath: process.execPath,
        bridgePath: join(tempDir(), "missing-bridge.js"),
        hqUrl: "http://127.0.0.1:9",
        agentId: "meera",
        tokenFile: "/nowhere/agent.json",
        hook: "PreToolUse",
      });
      const result = spawnSync("sh", ["-c", command], { input: "{}", encoding: "utf8" });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("the hook bridge failed");
      const stop = spawnSync("sh", ["-c", command.replace(/ PreToolUse \|\|.*$/u, " Stop")], {
        input: "{}",
        encoding: "utf8",
      });
      expect(stop.status).not.toBe(2);
    },
  );
});

const DENY_SHAPE = { hookSpecificOutput: { permissionDecision: "deny" } };
