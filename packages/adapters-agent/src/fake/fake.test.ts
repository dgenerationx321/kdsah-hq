import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Agent } from "@kdsah-hq/shared";
import { createFakeAgentAdapter } from "./adapter.js";
import { FAKE_DIR, FakeScriptSchema, type FakeScriptInput } from "./script.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-fake-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".git", "info"), { recursive: true });
  writeFileSync(
    join(dir, ".git", "info", "exclude"),
    "# git ls-files --others --exclude-from=.git/info/exclude\n",
  );
  return dir;
};

const agent = {
  id: "meera",
  name: "Meera",
  role: "frontend-dev",
  cli: "claude-code",
  sandboxMode: "lite",
  status: "idle",
  createdAt: "t",
} as Agent;
const script: FakeScriptInput = {
  version: 1,
  agent: { name: "Meera" },
  steps: [{ mcp: "get_my_task" }, { git: "branch" }],
};
const TOKEN = "t".repeat(43);

const adapter = () =>
  createFakeAgentAdapter({
    hqUrl: () => "http://127.0.0.1:7420",
    tokenFor: () => TOKEN,
    scriptFor: () => script,
    provider: { kind: "local", bare: "/remotes/app.git" },
  });

describe("fake script schema", () => {
  it("accepts a script and fills defaults", () => {
    const parsed = FakeScriptSchema.parse({
      version: 1,
      agent: { name: "Meera" },
      steps: [{ mcp: "check_inbox" }, { open_pr: { title: "[${task.id}] ${task.title}" } }],
    });
    expect(parsed.steps[0]).toEqual({ mcp: "check_inbox", args: {} });
    expect(parsed.steps[1]).toEqual({ open_pr: { title: "[${task.id}] ${task.title}", body: "" } });
  });

  it("accepts the Phase 1 gate steps (P1-16)", () => {
    const parsed = FakeScriptSchema.parse({
      version: 1,
      agent: { name: "Meera" },
      steps: [
        { try_tool: { name: "Write", input: { file_path: "src/a.ts" }, expect: "deny" } },
        { mcp_try: { tool: "list_workers", expect: "refused" } },
        { hook_as: { agentId: "leela", hook: "SessionStart" } },
        { connect: { host: "pastebin.com", expect: "blocked" } },
        { push_forbidden: "force" },
      ],
    });
    expect(parsed.steps[1]).toEqual({
      mcp_try: { tool: "list_workers", args: {}, expect: "refused" },
    });
  });

  it.each([
    [{ teleport: true }],
    [{ open_pr: { title: "${secret}" } }],
    [{ write: { path: "../outside.txt", content: "x" } }],
    [{ sleep: -1 }],
    [{ hook: "Explode" }],
    [{ try_tool: { name: "Write", input: {}, expect: "maybe" } }],
    [{ connect: { host: "x.com", expect: "open" } }],
    [{ push_forbidden: "delete" }],
    [{ mcp_try: { tool: "list_workers", expect: "perhaps" } }],
  ])("rejects step %j", (step) => {
    expect(
      FakeScriptSchema.safeParse({ version: 1, agent: { name: "M" }, steps: [step] }).success,
    ).toBe(false);
  });
});

describe("fake agent adapter", () => {
  it("is the test-only 'fake' kind and launches the compiled fake agent with node", () => {
    const a = adapter();
    expect(a.id).toBe("fake");
    const [node, bin] = a.launchCommand(agent);
    expect(node).toBe(process.execPath);
    expect(bin?.replaceAll("\\", "/")).toMatch(/adapters-agent\/dist\/fake\/bin\.js$/);
  });

  it("writes its config with the token only in an owner-only, git-excluded file", async () => {
    const dir = workspace();
    await adapter().writeConfig(agent, dir);
    await adapter().writeConfig(agent, dir);
    const config = JSON.parse(readFileSync(join(dir, FAKE_DIR, "config.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(config).toMatchObject({
      agentId: "meera",
      hooksBase: "http://127.0.0.1:7420/hooks/meera/",
      mcpUrl: "http://127.0.0.1:7420/mcp",
      token: TOKEN,
    });
    expect(readFileSync(join(dir, FAKE_DIR, "script.json"), "utf8")).not.toContain(TOKEN);
    const exclude = readFileSync(join(dir, ".git", "info", "exclude"), "utf8");
    expect(exclude.match(/^\.fake-agent\/$/gm)).toHaveLength(1);
    if (process.platform !== "win32") {
      expect(statSync(join(dir, FAKE_DIR, "config.json")).mode & 0o777).toBe(0o600);
    }
  });

  it("reads usage lines after an offset", () => {
    const dir = workspace();
    const transcript = join(dir, "transcript.jsonl");
    const first = `${JSON.stringify({ type: "usage", step: 1, model: "fake-small", inputTokens: 10, outputTokens: 2, cacheRead: 0, cacheWrite: 0 })}\n`;
    writeFileSync(
      transcript,
      first +
        `${JSON.stringify({ type: "note" })}\n` +
        `${JSON.stringify({ type: "usage", step: 2, model: "fake-small", inputTokens: 5, outputTokens: 1, cacheRead: 0, cacheWrite: 0 })}\n`,
    );
    const a = adapter();
    expect(a.parseUsage(transcript, 0).usage).toHaveLength(2);
    expect(a.parseUsage(transcript, Buffer.byteLength(first)).usage).toEqual([
      { model: "fake-small", inputTokens: 5, outputTokens: 1, cacheRead: 0, cacheWrite: 0 },
    ]);
    expect(a.parseUsage(join(dir, "missing.jsonl"), 0).usage).toEqual([]);
  });

  it("detects scripted auth and rate-limit markers", () => {
    const a = adapter();
    expect(a.isAuthError("FAKE_AUTH_ERROR")).toBe(true);
    expect(a.isAuthError("all fine")).toBe(false);
    expect(a.isRateLimited("FAKE_RATE_LIMIT reset=2026-12-01T10:00:00.000Z")).toEqual({
      resetAt: "2026-12-01T10:00:00.000Z",
    });
    expect(a.isRateLimited("nothing")).toBeNull();
  });
});

describe("review of PR #12: usage parsing", () => {
  it("ignores a partial last line the agent is still writing", () => {
    const dir = workspace();
    const transcript = join(dir, "transcript.jsonl");
    writeFileSync(
      transcript,
      `${JSON.stringify({ type: "usage", step: 1, model: "m", inputTokens: 1, outputTokens: 1, cacheRead: 0, cacheWrite: 0 })}\n{"type":"usa`,
    );
    expect(adapter().parseUsage(transcript, 0).usage).toHaveLength(1);
    expect(adapter().parseUsage(transcript, 5).usage).toEqual([]);
  });
});
