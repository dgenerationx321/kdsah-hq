import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BridgeConfigSchema, hookBridgeBin } from "@kdsah-hq/adapters-agent";
import { createAgentWorld } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const runBridge = (config: string, hook: string, input: unknown): Promise<string> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [hookBridgeBin(), config, hook]);
    let stdout = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
    child.on("close", () => {
      resolve(stdout);
    });
    child.stdin.end(JSON.stringify(input));
  });

/** The hook bridge against the real daemon: identity from the token, the guard's decision back. */
describe("hook bridge → daemon (§1.8)", () => {
  it("gets the guard's refusal for a push to the default branch", async () => {
    const w = await createAgentWorld(h);
    const workspace = w.workspaceOf("meera");
    mkdirSync(workspace, { recursive: true });
    const config = join(w.home.root, "bridge.json");
    writeFileSync(
      config,
      JSON.stringify(
        BridgeConfigSchema.parse({
          version: 1,
          hqUrl: w.daemon.url,
          agentId: "meera",
          token: w.tokens.meera,
        }),
      ),
    );
    const out = await runBridge(config, "PreToolUse", {
      session_id: "s1",
      cwd: workspace,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "git push origin HEAD:main" },
    });
    expect(JSON.parse(out)).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" },
    });
  });

  it("is refused for another agent's id, even with a valid token", async () => {
    const w = await createAgentWorld(h);
    const config = join(w.home.root, "bridge.json");
    writeFileSync(
      config,
      JSON.stringify({ version: 1, hqUrl: w.daemon.url, agentId: "ravi", token: w.tokens.meera }),
    );
    const out = await runBridge(config, "PreToolUse", {
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_input: { file_path: "README.md" },
    });
    expect(JSON.parse(out)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });
});
