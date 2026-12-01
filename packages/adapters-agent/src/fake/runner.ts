import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { runGit } from "@kdsah-hq/adapters-git";
import { createLocalBareGitProvider } from "@kdsah-hq/adapters-git/testing";
import { HqError, type GitProvider } from "@kdsah-hq/shared";
import {
  FAKE_DIR,
  FakeAgentConfigSchema,
  FakeScriptSchema,
  type FakeAgentConfig,
  type FakeStep,
} from "./script.js";

interface TaskView {
  taskId: string;
  title: string;
  branch?: string;
  status: string;
}

export interface RunnerDeps {
  /** The agent's workspace (its git clone). */
  workspace: string;
  env: Record<string, string | undefined>;
  log: (line: Record<string, unknown>) => void;
  /** How long MCP calls keep retrying while HQ is unreachable. */
  mcpRetryMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A step that cannot succeed as written (or was refused by HQ); never retried. */
class ScriptError extends HqError {
  constructor(message: string) {
    super("VALIDATION_FAILED", message);
    this.name = "ScriptError";
  }
}

/**
 * Only "HQ is unreachable" is worth retrying (the daemon may be restarting). HTTP 4xx answers, MCP
 * protocol errors and refused tools fail at once, so a bad token shows up immediately.
 */
const isUnreachable = (error: unknown): boolean => {
  if (error instanceof HqError) return false;
  const status = (error as { code?: unknown }).code;
  if (typeof status === "number" && status >= 400 && status < 500) return false;
  if (typeof status === "number" && status >= 500) return true;
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
  const text = `${error instanceof Error ? error.message : String(error)} ${cause}`;
  return /fetch failed|ECONNREFUSED|ECONNRESET|EPIPE|socket hang up|ETIMEDOUT|terminated|other side closed/i.test(
    text,
  );
};

/**
 * Runs a fake agent's script (phase-0.md §4). Every step checks its effect before acting, so after a
 * crash or a daemon restart the script simply runs again from the top and continues where git and
 * HQ say it is — the same information a real agent gets from its resume prompt. Returns an exit code.
 */
export const runFakeAgent = async (deps: RunnerDeps): Promise<number> => {
  const { workspace, env, log } = deps;
  const dir = join(workspace, FAKE_DIR);
  const config: FakeAgentConfig = FakeAgentConfigSchema.parse(
    JSON.parse(readFileSync(join(dir, "config.json"), "utf8")),
  );
  const script = FakeScriptSchema.parse(JSON.parse(readFileSync(join(dir, "script.json"), "utf8")));
  const transcript = join(dir, "transcript.jsonl");
  const sessionId = `fake-${config.agentId}-${String(process.pid)}`;
  const provider: GitProvider = createLocalBareGitProvider({ bare: config.provider.bare });
  const git = (args: string[]) => runGit(args, { cwd: workspace });
  let task: TaskView | undefined;

  const fill = (text: string): string =>
    text.replace(/\$\{task\.(id|title|branch)\}/g, (_m, key: string) => {
      if (task === undefined) throw new ScriptError("The script uses ${task.*} before get_my_task");
      const value = key === "id" ? task.taskId : key === "title" ? task.title : task.branch;
      if (value === undefined) throw new ScriptError(`The task has no ${key}`);
      return value;
    });

  /** Fills ${task.*} in every string inside MCP arguments (e.g. write_handoff's taskId). */
  const fillArgs = (value: unknown): Record<string, unknown> => {
    const walk = (v: unknown): unknown =>
      typeof v === "string"
        ? fill(v)
        : Array.isArray(v)
          ? v.map(walk)
          : typeof v === "object" && v !== null
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
            : v;
    return walk(value) as Record<string, unknown>;
  };

  /** Hooks are fire-and-forget, like Claude Code's: a failed POST is logged and dropped. */
  const hook = async (name: string, extra: Record<string, unknown> = {}): Promise<void> => {
    try {
      const response = await fetch(`${config.hooksBase}${name}`, {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          session_id: sessionId,
          cwd: workspace,
          transcript_path: transcript,
          hook_event_name: name,
          ...extra,
        }),
        signal: AbortSignal.timeout(5_000),
      });
      log({ action: "hook", hook: name, status: response.status });
    } catch (error) {
      log({ action: "hook-dropped", hook: name, error: String(error) });
    }
  };

  /** MCP calls retry while HQ is unreachable (it may be restarting), as a model would retry a tool. */
  const mcp = async (tool: string, args: Record<string, unknown>): Promise<string> => {
    const deadline = Date.now() + (deps.mcpRetryMs ?? 60_000);
    for (let attempt = 0; ; attempt += 1) {
      const client = new Client({ name: "fake-agent", version: "0.0.0" });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
            requestInit: { headers: { authorization: `Bearer ${config.token}` } },
          }),
        );
        const result = (await client.callTool({ name: tool, arguments: args })) as {
          isError?: boolean;
          content: { type: string; text?: string }[];
        };
        const text = result.content.map((c) => c.text ?? "").join("\n");
        if (result.isError === true) throw new ScriptError(`${tool} was refused: ${text}`);
        log({ action: "mcp", tool });
        return text;
      } catch (error) {
        if (!isUnreachable(error) || Date.now() > deadline) throw error;
        log({ action: "mcp-retry", tool, attempt, error: String(error) });
        await sleep(Math.min(2_000, 100 * 2 ** attempt));
      } finally {
        await client.close().catch(() => undefined);
      }
    }
  };

  const remoteHead = async (branch: string): Promise<string | undefined> => {
    const out = (
      await git(["ls-remote", "--heads", "origin", `refs/heads/${branch}`])
    ).stdout.trim();
    return out === "" ? undefined : out.split(/\s+/)[0];
  };

  const requireBranch = (): string => {
    const branch = task?.branch;
    if (branch === undefined)
      throw new ScriptError("The task has no branch yet (call get_my_task first)");
    return branch;
  };

  const run = async (step: FakeStep, index: number): Promise<number | undefined> => {
    if ("hook" in step) {
      await hook(
        step.hook,
        step.tool === undefined ? {} : { tool_name: step.tool.name, tool_input: step.tool.input },
      );
    } else if ("mcp" in step) {
      const text = await mcp(step.mcp, fillArgs(step.args));
      if (step.mcp === "get_my_task") {
        const parsed = JSON.parse(text) as { task: TaskView | null };
        if (parsed.task === null)
          throw new ScriptError("HQ says no task is assigned to this agent");
        task = parsed.task;
      }
    } else if ("write" in step) {
      const path = join(workspace, step.write.path);
      const content = fill(step.write.content);
      if (existsSync(path) && readFileSync(path, "utf8") === content) return undefined;
      const toolInput = { file_path: path };
      await hook("PreToolUse", { tool_name: "Write", tool_input: toolInput });
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      await hook("PostToolUse", { tool_name: "Write", tool_input: toolInput });
    } else if ("git" in step) {
      const branch = requireBranch();
      if (step.git === "branch") {
        const current = (await git(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
        if (current === branch) return undefined;
        await git(["fetch", "--quiet", "origin"]);
        const local = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
          () => true,
          () => false,
        );
        if (local) await git(["checkout", "--quiet", branch]);
        else if ((await remoteHead(branch)) !== undefined) {
          await git(["checkout", "--quiet", "-b", branch, "--track", `origin/${branch}`]);
        } else await git(["checkout", "--quiet", "-b", branch, `origin/${config.defaultBranch}`]);
      } else if (step.git === "commit") {
        const dirty = (await git(["status", "--porcelain"])).stdout.trim() !== "";
        if (!dirty) {
          // Done if this branch already holds a commit for the task — even one merged meanwhile.
          const id = task?.taskId ?? "";
          const log = (await git(["log", "-n", "200", "--format=%B", "HEAD"])).stdout;
          if (log.includes(`HQ-Task: ${id}`)) return undefined;
          throw new ScriptError("Nothing to commit and no commit for this task yet");
        }
        await git(["add", "--all"]);
        // Like a real CLI: the workspace sets HQ's identity for this agent (P1-07). Only a bare
        // clone without it (unit tests of the runner) gets one here.
        const configured = await git(["config", "--local", "user.email"]).then(
          () => true,
          () => false,
        );
        const identity = configured
          ? []
          : [
              "-c",
              `user.name=${config.agentName} (KDSah-HQ)`,
              "-c",
              `user.email=${config.agentId}@agents.kdsah-hq.local`,
            ];
        await git([
          ...identity,
          "commit",
          "--quiet",
          "-m",
          `${task?.title ?? "Work"}\n\nHQ-Task: ${task?.taskId ?? ""}`,
        ]);
      } else {
        const head = (await git(["rev-parse", "HEAD"])).stdout.trim();
        if ((await remoteHead(branch)) === head) return undefined;
        // Work already merged is never pushed again.
        const prs = await provider.listPullRequests();
        if (prs.some((pr) => pr.branch === branch && pr.state === "merged")) return undefined;
        await git(["push", "--quiet", "-u", "origin", branch]);
      }
    } else if ("open_pr" in step) {
      const branch = requireBranch();
      // Any PR for this branch (open, merged or closed) means the step is done: a resumed agent must
      // never open a second PR for work that was already proposed or merged.
      const existing = (await provider.listPullRequests()).find((pr) => pr.branch === branch);
      if (existing !== undefined) return undefined;
      await provider.createPullRequest({
        branch,
        title: fill(step.open_pr.title),
        body: fill(step.open_pr.body),
      });
    } else if ("usage" in step) {
      const marker = `"step":${String(index)},`;
      if (existsSync(transcript) && readFileSync(transcript, "utf8").includes(marker))
        return undefined;
      mkdirSync(dir, { recursive: true });
      appendFileSync(
        transcript,
        `${JSON.stringify({ type: "usage", step: index, model: step.usage.model, inputTokens: step.usage.input, outputTokens: step.usage.output, cacheRead: 0, cacheWrite: 0 })}\n`,
      );
    } else if ("pause_point" in step) {
      const wanted = (env.KDSAH_FAKE_PAUSE ?? "").split(",").includes(step.pause_point);
      const passed = join(dir, `passed-${step.pause_point}`);
      if (!wanted || existsSync(passed)) return undefined;
      const paused = join(dir, `paused-${step.pause_point}`);
      writeFileSync(paused, String(process.pid));
      log({ action: "paused", at: step.pause_point });
      while (existsSync(paused)) await sleep(50);
      writeFileSync(passed, "");
    } else if ("wait_for" in step) {
      const branch = requireBranch();
      const deadline = Date.now() + step.wait_for.timeoutMs;
      for (;;) {
        const prs = await provider.listPullRequests();
        if (prs.some((pr) => pr.branch === branch && pr.state === "merged")) return undefined;
        if (Date.now() > deadline)
          throw new ScriptError(`The PR for ${branch} was not merged in time`);
        await sleep(200);
      }
    } else if ("sleep" in step || "stall" in step) {
      await sleep("sleep" in step ? step.sleep : step.stall);
    } else {
      return step.exit;
    }
    return undefined;
  };

  try {
    for (const [index, step] of script.steps.entries()) {
      log({ action: "step", index, step: Object.keys(step)[0] });
      const exitCode = await run(step, index);
      if (exitCode !== undefined) return exitCode;
    }
    log({ action: "done" });
    return 0;
  } catch (error) {
    log({ action: "failed", error: error instanceof Error ? error.message : String(error) });
    return 1;
  }
};
