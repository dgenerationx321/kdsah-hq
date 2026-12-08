import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AgentIdSchema, type Agent } from "@kdsah-hq/shared";
import { tokenFilePath, VM_LAUNCHER, vmPath } from "../bridge/config.js";
import { CODEX_FIRST_PROMPT, CODEX_WINDOWS_SHIM, createCodexAdapter } from "./adapter.js";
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
      `mcp_servers.kdsah-hq={ command = "/usr/bin/node", args = ["/opt/hq/mcp-proxy.js", "http://127.0.0.1:7420", ${JSON.stringify(tokenFilePath(ws))}], required = true, startup_timeout_sec = 20, tool_timeout_sec = 120 }`,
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
    expect(pre).toContain("exit 2"); // a failing bridge blocks the tool
    // Windows: no quotes at all in the command line (cmd strips them); the shim holds the paths.
    expect(pre).toContain(
      'commandWindows = ".git\\\\kdsah-hq\\\\codex-hook.cmd http://127.0.0.1:7420 ravi .git\\\\kdsah-hq\\\\agent.json PreToolUse"',
    );
    expect(values[0]).toBe("features.hooks=true"); // a user's hooks = false cannot switch HQ's off
    expect(() =>
      createCodexAdapter({
        hqUrl: () => "http://127.0.0.1:7420",
        tokenFor: () => TOKEN,
        workspaceOf: () => ws,
        binary: "C:\\npm\\codex.cmd",
      }).launchCommand(agent),
    ).toThrow(/codex.exe/u);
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

  it("writes inline TOML that escapes like TOML basic strings, and refuses what TOML cannot hold", () => {
    expect(tomlInline({ a: 'say "hi"\n', b: [1, true], c: "del\u007f" })).toBe(
      '{ a = "say \\"hi\\"\\n", b = [1, true], c = "del\\u007F" }',
    );
    expect(() => tomlInline({ "odd key": 1 })).toThrow(/bare key/u);
    expect(() => tomlInline("\ud800")).toThrow(/surrogate/u);
    expect(() => tomlInline(Number.NaN)).toThrow(/finite/u);
  });

  it.runIf(process.platform === "win32")(
    "the Windows shim runs through cmd /d /s /c, passes the decision, and blocks when the bridge fails",
    async () => {
      const ws = workspace();
      const tools = join(ws, "bridge dir with space");
      mkdirSync(tools, { recursive: true });
      const good = join(tools, "good.cjs");
      const bad = join(tools, "bad.cjs");
      writeFileSync(good, "process.stdout.write(JSON.stringify({ args: process.argv.slice(2) }))");
      writeFileSync(bad, "process.exit(3)");
      const run = async (bridgePath: string, hook: string) => {
        const adapter = createCodexAdapter({
          hqUrl: () => "http://127.0.0.1:7420",
          tokenFor: () => TOKEN,
          workspaceOf: () => ws,
          nodePath: process.execPath, // C:\Program Files\nodejs\node.exe on CI: has a space
          bridgePath,
          proxyPath: "unused",
        });
        await adapter.writeConfig(agent, ws);
        const command = `${CODEX_WINDOWS_SHIM} http://127.0.0.1:7420 ravi .git\\kdsah-hq\\agent.json ${hook}`;
        return spawnSync("cmd", ["/d", "/s", "/c", command], { cwd: ws, encoding: "utf8" });
      };
      const ok = await run(good, "PreToolUse");
      expect(ok.status).toBe(0);
      expect(JSON.parse(ok.stdout)).toEqual({
        args: ["http://127.0.0.1:7420", "ravi", ".git\\kdsah-hq\\agent.json", "PreToolUse"],
      });
      const failed = await run(bad, "PreToolUse");
      expect(failed.status).toBe(2);
      expect(failed.stderr).toContain("the hook bridge failed");
      expect((await run(bad, "Stop")).status).toBe(3);
    },
  );
});

describe("Codex in sbx (ADR 0019)", () => {
  it("talks HTTP MCP with the token from the sandbox env, and runs the bridge copy through the VM launcher (ADR 0069)", async () => {
    const ws = workspace();
    const sbxAgent = { ...agent, sandboxMode: "sbx" } as unknown as Agent;
    const tools = join(ws, "host-tools");
    mkdirSync(tools, { recursive: true });
    const bridge = join(tools, "hook-bridge.js");
    writeFileSync(bridge, "// bridge");
    const adapter = createCodexAdapter({
      hqUrl: () => "http://host.docker.internal:7420",
      tokenFor: () => TOKEN,
      workspaceOf: () => ws,
      bridgePath: bridge,
    });
    await adapter.writeConfig(sbxAgent, ws);
    expect(readFileSync(join(ws, ".git", "kdsah-hq", "bin", "hook-bridge.mjs"), "utf8")).toBe(
      "// bridge",
    );
    const command = adapter.launchCommand(sbxAgent);
    const values = command.filter((_, n) => command[n - 1] === "-c");
    expect(values.find((v) => v.startsWith("mcp_servers."))).toBe(
      'mcp_servers.kdsah-hq={ url = "http://host.docker.internal:7420/mcp", bearer_token_env_var = "HQ_AGENT_TOKEN", required = true, startup_timeout_sec = 20, tool_timeout_sec = 120 }',
    );
    const pre = values.find((v) => v.startsWith("hooks.PreToolUse=")) ?? "";
    expect(pre).toContain(`'sh' '${vmPath(join(ws, VM_LAUNCHER))}'`);
    expect(pre).toContain(vmPath(join(ws, ".git", "kdsah-hq", "agent.json")));
    expect(pre).not.toContain("commandWindows");
    expect(command.join(" ")).not.toContain(TOKEN);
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

  it("keeps the model and the running total across reads split anywhere", () => {
    const file = join(FIXTURES, "rollout.jsonl");
    const lines = readFileSync(file, "utf8").split("\n");
    for (const cut of [2, 4, 5, 6]) {
      const offset = Buffer.byteLength(lines.slice(0, cut).join("\n") + "\n");
      const first = parseCodexUsage(file, 0, offset);
      const second = parseCodexUsage(file, first.nextOffset);
      const all = [...first.usage, ...second.usage];
      expect(all.map((u) => [u.model, u.inputTokens])).toEqual([
        ["gpt-5.1-codex", 2000],
        ["gpt-5.1-codex", 1000],
      ]);
    }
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
    expect(isCodexRateLimited("GET /api -> 429 Too Many Requests (expected)", now)).toBeNull();
  });
});
