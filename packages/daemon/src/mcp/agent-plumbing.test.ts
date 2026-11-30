import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseEvent,
  type HqEvent,
  type RegisterProjectResult,
  type RoleId,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { mintAgentToken } from "../agents/tokens.js";
import type { RunningDaemon } from "../lifecycle/daemon.js";
import { createHarness } from "../testing/harness.js";
import { toolTarget } from "../hooks/target.js";
import { TOOL_ACL } from "./acl.js";
import { REGISTERED_TOOLS } from "./tools.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

/** A daemon with one project, agents hired with known tokens, and task M1-T01 assigned to meera. */
const setup = async () => {
  const daemon = await h.daemon(h.home());
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: await h.repo("app") } })
  ).json()) as RegisterProjectResult;
  const runtime = daemon.registry.runtime(project.id);
  const hire = (agentId: string, role: RoleId) => {
    const { token, tokenHash } = mintAgentToken();
    runtime.store.append(ev("agent.hired", { agentId, name: agentId, role, tokenHash }), {
      actor: "hq",
    });
    return token;
  };
  const tokens = {
    meera: hire("meera", "frontend-dev"),
    ravi: hire("ravi", "backend-dev"),
    lead: hire("leela", "lead"),
  };
  runtime.store.appendMany([ev("task.created"), ev("task.assigned")], { actor: "hq" });
  return { daemon, runtime, tokens };
};

const hook = (
  daemon: RunningDaemon,
  agentId: string,
  event: string,
  token: string,
  body: unknown = {},
) =>
  fetch(`${daemon.url}/hooks/${agentId}/${event}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const mcpClient = async (daemon: RunningDaemon, token: string) => {
  const client = new Client({ name: "test-agent", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${daemon.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  h.defer(() => client.close());
  return client;
};

const text = (result: unknown): string => {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return content.map((c) => c.text).join("\n");
};

describe("agent tokens", () => {
  it("are unique and only their hash is kept", () => {
    const a = mintAgentToken();
    const b = mintAgentToken();
    expect(a.token).not.toBe(b.token);
    expect(a.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.tokenHash).not.toContain(a.token);
  });
});

describe("hook receiver", () => {
  it("refuses unknown tokens, another agent's id, unknown hooks and bad payloads", async () => {
    const { daemon, tokens } = await setup();
    expect((await hook(daemon, "meera", "Stop", "x".repeat(43))).status).toBe(401);
    expect((await hook(daemon, "meera", "Stop", tokens.ravi)).status).toBe(403);
    expect((await hook(daemon, "meera", "Explode", tokens.meera)).status).toBe(404);
    expect(
      (await hook(daemon, "meera", "SessionStart", tokens.meera, { session_id: 42 })).status,
    ).toBe(400);
  });

  it("turns lifecycle hooks into agent states, once each", async () => {
    const { daemon, runtime, tokens } = await setup();
    const before = [...runtime.store.since(0)].length;
    for (const [event, body] of [
      ["SessionStart", { session_id: "s-1" }],
      ["UserPromptSubmit", {}],
      ["UserPromptSubmit", {}],
      ["PreToolUse", { tool_name: "Write" }],
      ["Notification", { message: "waiting" }],
      ["Stop", {}],
      ["SessionEnd", {}],
    ] as const) {
      const response = await hook(daemon, "meera", event, tokens.meera, body);
      expect(response.status, event).toBe(200);
      expect(await response.json()).toEqual({});
    }
    const states = [...runtime.store.since(before)].map((e) =>
      e.type === "agent.state" ? e.status : e.type,
    );
    expect(states).toEqual(["idle", "working", "idle", "offline"]);
    expect(runtime.engine.state("agents").meera).toMatchObject({ status: "offline" });
  });

  it("records tool use against the agent's task with a safe target", async () => {
    const { daemon, runtime, tokens } = await setup();
    const cwd = "/work/agents/meera";
    await hook(daemon, "meera", "PostToolUse", tokens.meera, {
      tool_name: "Write",
      cwd,
      tool_input: { file_path: `${cwd}/src/hello.txt` },
    });
    await hook(daemon, "meera", "PostToolUse", tokens.meera, {
      tool_name: "Bash",
      cwd,
      tool_input: {
        command: "curl -H 'Authorization: Bearer abcdef' https://x.test?token=supersecret123",
      },
    });
    const used = [...runtime.store.since(0)].flatMap((e) => (e.type === "tool.used" ? [e] : []));
    expect(used.map((e) => [e.taskId, e.tool, e.target])).toEqual([
      ["M1-T01", "Write", "src/hello.txt"],
      ["M1-T01", "Bash", expect.stringContaining("[REDACTED]") as string],
    ]);
    expect(JSON.stringify(used)).not.toContain("supersecret123");
    expect(JSON.stringify(used)).not.toContain("abcdef");
  });

  it("refuses a stopped agent's token", async () => {
    const { daemon, runtime, tokens } = await setup();
    runtime.store.append(
      ev("agent.state", {
        agentId: "ravi",
        status: "stopped",
        reason: undefined,
        resetAt: undefined,
      }),
      { actor: "hq" },
    );
    expect((await hook(daemon, "ravi", "Stop", tokens.ravi)).status).toBe(401);
  });
});

describe("tool targets", () => {
  it("shorten commands to 120 characters and hide secrets", () => {
    expect(toolTarget({ command: `echo ${"word ".repeat(60)}` }, undefined)).toHaveLength(120);
    expect(toolTarget({ command: `echo ${"a".repeat(200)}` }, undefined)).toBe("echo [REDACTED]");
    expect(toolTarget({ command: "GITHUB_TOKEN=ghp_x1 npm publish" }, undefined)).toBe(
      "GITHUB_TOKEN=[REDACTED] npm publish",
    );
    expect(toolTarget({ command: "deploy --api-key=sk_live_123" }, undefined)).toBe(
      "deploy --api-key=[REDACTED]",
    );
    expect(toolTarget({ file_path: "/elsewhere/deep/nested/file.ts" }, "/work/me")).toBe(
      "deep/nested/file.ts",
    );
    expect(toolTarget("nope", undefined)).toBeUndefined();
  });
});

describe("Team MCP server", () => {
  it("refuses requests without a valid agent token", async () => {
    const { daemon } = await setup();
    const response = await fetch(`${daemon.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
  });

  it("lists the Phase 0 tools, and every registered tool has an ACL row", async () => {
    const { daemon, tokens } = await setup();
    const client = await mcpClient(daemon, tokens.meera);
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([...REGISTERED_TOOLS].sort());
    for (const name of names) expect(Object.keys(TOOL_ACL)).toContain(name);
  });

  it("get_my_task returns the task and starts it once", async () => {
    const { daemon, runtime, tokens } = await setup();
    const client = await mcpClient(daemon, tokens.meera);
    const first = JSON.parse(
      text(await client.callTool({ name: "get_my_task", arguments: {} })),
    ) as { task: { taskId: string; status: string; files: string[] } };
    expect(first.task).toMatchObject({
      taskId: "M1-T01",
      status: "in_progress",
      files: ["src/hello.txt"],
    });
    await client.callTool({ name: "get_my_task", arguments: {} });
    const moves = [...runtime.store.since(0)].filter((e) => e.type === "task.status");
    expect(moves).toHaveLength(1);
    expect(moves[0]?.actor).toBe("meera");
  });

  it("says there is no task for an agent without one", async () => {
    const { daemon, tokens } = await setup();
    const client = await mcpClient(daemon, tokens.ravi);
    expect(text(await client.callTool({ name: "get_my_task", arguments: {} }))).toContain(
      "No task is assigned",
    );
  });

  it("tells a role it may not call a tool, instead of acting", async () => {
    const { daemon, runtime, tokens } = await setup();
    const client = await mcpClient(daemon, tokens.lead);
    const result = await client.callTool({ name: "get_my_task", arguments: {} });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe("Your role (lead) may not call get_my_task");
    expect([...runtime.store.since(0)].filter((e) => e.type === "task.status")).toHaveLength(0);
  });

  it("records a handoff only for the caller's own task", async () => {
    const { daemon, runtime, tokens } = await setup();
    const args = {
      taskId: "M1-T01",
      summary: "Adds src/hello.txt",
      howToTest: ["cat src/hello.txt"],
    };
    const foreign = await (
      await mcpClient(daemon, tokens.ravi)
    ).callTool({ name: "write_handoff", arguments: args });
    expect(foreign.isError).toBe(true);
    expect(text(foreign)).toMatch(/not the task you are working on/);
    const meera = await mcpClient(daemon, tokens.meera);
    const tooEarly = await meera.callTool({ name: "write_handoff", arguments: args });
    expect(tooEarly.isError).toBe(true);
    await meera.callTool({ name: "get_my_task", arguments: {} });
    const own = await meera.callTool({ name: "write_handoff", arguments: args });
    expect(own.isError).not.toBe(true);
    const handoffs = [...runtime.store.since(0)].filter((e) => e.type === "handoff.written");
    expect(handoffs).toEqual([
      expect.objectContaining({
        taskId: "M1-T01",
        agentId: "meera",
        files: ["src/hello.txt"],
        risky: [],
        leftOut: [],
      }),
    ]);
  });

  it("records a status line and returns an empty inbox", async () => {
    const { daemon, runtime, tokens } = await setup();
    const client = await mcpClient(daemon, tokens.meera);
    await client.callTool({ name: "set_my_status", arguments: { text: "Adding the greeting" } });
    expect(text(await client.callTool({ name: "check_inbox", arguments: {} }))).toBe(
      '{"messages":[]}',
    );
    const status = [...runtime.store.since(0)].find((e) => e.type === "tool.used");
    expect(status).toMatchObject({
      tool: "set_my_status",
      target: "Adding the greeting",
      taskId: "M1-T01",
    });
  });
});

describe("review of PR #11", () => {
  it("routine hooks do not undo a pause, but SessionEnd still marks the agent offline", async () => {
    const { daemon, runtime, tokens } = await setup();
    runtime.store.append(
      ev("agent.state", {
        agentId: "meera",
        status: "paused",
        reason: "budget",
        resetAt: undefined,
      }),
      { actor: "hq" },
    );
    for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) {
      await hook(daemon, "meera", event, tokens.meera, { session_id: "s-9" });
    }
    expect(runtime.engine.state("agents").meera).toMatchObject({
      status: "paused",
      reason: "budget",
    });
    await hook(daemon, "meera", "SessionEnd", tokens.meera);
    expect(runtime.engine.state("agents").meera?.status).toBe("offline");
  });

  it("refuses a payload whose hook_event_name does not match the URL", async () => {
    const { daemon, tokens } = await setup();
    const response = await hook(daemon, "meera", "SessionStart", tokens.meera, {
      hook_event_name: "SessionEnd",
    });
    expect(response.status).toBe(400);
  });

  it("redacts secrets passed as separate flags, glued flags and URL credentials", () => {
    expect(toolTarget({ command: "gh auth login --with-token ghp_short1" }, undefined)).toBe(
      "gh auth login --with-token [REDACTED]",
    );
    expect(toolTarget({ command: "psql postgres://app:S3cret@db/x" }, undefined)).toBe(
      "psql postgres://[REDACTED]@db/x",
    );
    expect(toolTarget({ command: "mysql -u root -pHunter2 shop" }, undefined)).toBe(
      "mysql -u root -p[REDACTED] shop",
    );
    expect(toolTarget({ command: "mkdir -p src/app" }, undefined)).toBe("mkdir -p src/app");
  });

  it("never stores a full path outside the workspace", () => {
    expect(toolTarget({ file_path: "/etc/kumar/secrets/prod.env" }, "/work/agents/meera")).toBe(
      "kumar/secrets/prod.env",
    );
    expect(toolTarget({ file_path: "/work/agents/meera" }, "/work/agents/meera")).toBe(
      "work/agents/meera",
    );
    if (process.platform === "win32") {
      const otherDrive = String.raw`D:\Users\kumar\secrets\prod.env`;
      expect(toolTarget({ file_path: otherDrive }, String.raw`C:\work\meera`)).toBe(
        "kumar/secrets/prod.env",
      );
    }
  });

  it("refuses a handoff for a finished task", async () => {
    const { daemon, runtime, tokens } = await setup();
    const meera = await mcpClient(daemon, tokens.meera);
    await meera.callTool({ name: "get_my_task", arguments: {} });
    runtime.store.appendMany(
      [
        ev("task.status", { from: "in_progress", to: "checks" }),
        ev("task.status", { from: "checks", to: "gates" }),
        ev("task.status", { from: "gates", to: "ready_to_merge" }),
        ev("task.status", { from: "ready_to_merge", to: "done" }),
      ],
      { actor: "hq" },
    );
    const result = await meera.callTool({
      name: "write_handoff",
      arguments: { taskId: "M1-T01", summary: "Late rewrite of it", howToTest: ["x"] },
    });
    expect(result.isError).toBe(true);
  });

  it("answers GET /mcp with 405 and Allow: POST", async () => {
    const { daemon, tokens } = await setup();
    const response = await fetch(`${daemon.url}/mcp`, {
      headers: { authorization: `Bearer ${tokens.meera}` },
    });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it("keeps serving agents when another project cannot be opened", async () => {
    const { daemon, tokens } = await setup();
    const fs = await import("node:fs");
    const path = await import("node:path");
    const brokenId = "broken-abcdef";
    daemon.globalDb.sqlite
      .prepare(
        "INSERT INTO projects (id, name, repo_root, created_at) VALUES (?, 'Broken', '/nowhere/broken', '0')",
      )
      .run(brokenId);
    expect(daemon.registry.list().map((p) => p.id)).toContain(brokenId);
    // A file where the project folder should be: opening this project fails.
    const home = path.dirname(daemon.globalDb.sqlite.name);
    fs.mkdirSync(join(home, "projects"), { recursive: true });
    fs.writeFileSync(join(home, "projects", brokenId), "not a folder");
    expect((await hook(daemon, "meera", "Stop", "y".repeat(43))).status).toBe(401);
    expect((await hook(daemon, "meera", "Stop", tokens.meera)).status).toBe(200);
  });
});
