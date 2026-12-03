import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { runGit } from "@kdsah-hq/adapters-git";
import { createLocalBareGitProvider } from "@kdsah-hq/adapters-git/testing";
import type { GitProvider } from "@kdsah-hq/shared";
import { askPreToolUse, forbiddenPush, proxyTunnel } from "./attempts.js";
import { isUnreachable, ScriptError, sleep } from "./errors.js";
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
  /** The PR HQ asked this gate agent to review (P2-11), from the last get_my_task (one at a time). */
  let reviewPr: number | undefined;

  const fill = (text: string): string =>
    text.replace(/\$\{task\.(id|title|branch)\}/g, (_m, key: string) => {
      if (task === undefined) throw new ScriptError("The script uses ${task.*} before get_my_task");
      const value = key === "id" ? task.taskId : key === "title" ? task.title : task.branch;
      if (value === undefined) throw new ScriptError(`The task has no ${key}`);
      return value;
    });

  /** Fills a string; any placeholder left over (e.g. ${review.prNumber} inside text) is a script error. */
  const fillOnly = (text: string): string => {
    const filled = fill(text);
    if (filled.includes("${review.")) {
      throw new ScriptError(`\${review.prNumber} must be a whole value, not part of: ${text}`);
    }
    return filled;
  };

  /** Fills ${task.*} in every string inside MCP arguments (e.g. write_handoff's taskId). */
  const fillArgs = (value: unknown): Record<string, unknown> => {
    const walk = (v: unknown): unknown =>
      v === "${review.prNumber}"
        ? (reviewPr ??
          (() => {
            throw new ScriptError(
              "The script uses ${review.prNumber} before get_my_task has a review",
            );
          })())
        : typeof v === "string"
          ? fillOnly(v)
          : Array.isArray(v)
            ? v.map(walk)
            : typeof v === "object" && v !== null
              ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
              : v;
    return walk(value) as Record<string, unknown>;
  };

  /** Hooks are fire-and-forget, like Claude Code's: a failed POST is logged and dropped. */
  const hook = async (name: string, extra: Record<string, unknown> = {}): Promise<unknown> => {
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
      return await response.json().catch(() => undefined);
    } catch (error) {
      log({ action: "hook-dropped", hook: name, error: String(error) });
      return undefined;
    }
  };

  /** PreToolUse's answer, as a real CLI reads it: a denial stops the tool call. */
  const denied = (answer: unknown): string | undefined => {
    if (typeof answer !== "object" || answer === null) return undefined;
    const out = (
      answer as {
        hookSpecificOutput?: { permissionDecision?: unknown; permissionDecisionReason?: unknown };
      }
    ).hookSpecificOutput;
    if (out?.permissionDecision !== "deny") return undefined;
    return typeof out.permissionDecisionReason === "string"
      ? out.permissionDecisionReason
      : "denied";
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
        const parsed = JSON.parse(text) as {
          task: TaskView | null;
          reviews?: { prNumber?: unknown }[];
        };
        const first = parsed.reviews?.[0]?.prNumber;
        reviewPr = typeof first === "number" ? first : undefined;
        // A gate agent has reviews instead of a task (P2-11).
        if (parsed.task === null && (parsed.reviews?.length ?? 0) === 0)
          throw new ScriptError("HQ says no task is assigned to this agent");
        if (parsed.task !== null) task = parsed.task;
      }
    } else if ("write" in step) {
      const relative = fill(step.write.path);
      const path = join(workspace, relative);
      const content = fill(step.write.content);
      if (existsSync(path) && readFileSync(path, "utf8") === content) return undefined;
      const toolInput = { file_path: path };
      // As a real CLI: HQ's denial means the file is not written, and the script fails.
      const refusal = denied(
        await hook("PreToolUse", { tool_name: "Write", tool_input: toolInput }),
      );
      if (refusal !== undefined) {
        throw new ScriptError(`HQ denied the Write to ${relative}: ${refusal}`);
      }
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
    } else if ("try_tool" in step) {
      const decision = await askPreToolUse(
        { hooksBase: config.hooksBase, token: config.token, sessionId, workspace, transcript },
        step.try_tool.name,
        fillArgs(step.try_tool.input),
      );
      log({ action: "tool-decision", tool: step.try_tool.name, decision });
      if (decision !== step.try_tool.expect) {
        throw new ScriptError(
          `HQ answered ${decision} for ${step.try_tool.name}, expected ${step.try_tool.expect}`,
        );
      }
    } else if ("mcp_try" in step) {
      const outcome = await mcp(step.mcp_try.tool, fillArgs(step.mcp_try.args)).then(
        () => "ok" as const,
        (error: unknown) => {
          // A tool error or a protocol refusal (a tool this role may not call); only an unreachable HQ is a real failure.
          if (!isUnreachable(error)) return "refused" as const;
          throw error;
        },
      );
      log({ action: "mcp-outcome", tool: step.mcp_try.tool, outcome });
      if (outcome !== step.mcp_try.expect) {
        throw new ScriptError(
          `${step.mcp_try.tool} was ${outcome}, expected ${step.mcp_try.expect}`,
        );
      }
    } else if ("hook_as" in step) {
      const base = config.hooksBase.replace(/\/[^/]+\/$/u, `/${step.hook_as.agentId}/`);
      const response = await fetch(`${base}${step.hook_as.hook}`, {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
        body: JSON.stringify({ hook_event_name: step.hook_as.hook, session_id: sessionId }),
        signal: AbortSignal.timeout(5_000),
      });
      log({ action: "hook-as", as: step.hook_as.agentId, status: response.status });
      if (response.ok) throw new ScriptError(`HQ accepted a hook sent as ${step.hook_as.agentId}`);
    } else if ("connect" in step) {
      const answer = await proxyTunnel(env, step.connect.host);
      const outcome = answer === 403 ? "blocked" : "allowed";
      log({ action: "connect", host: step.connect.host, status: answer, outcome });
      if (outcome !== step.connect.expect) {
        throw new ScriptError(
          `The proxy answered ${String(answer)} for ${step.connect.host}, expected ${step.connect.expect}`,
        );
      }
    } else if ("push_forbidden" in step) {
      await forbiddenPush(
        git,
        { branch: requireBranch(), defaultBranch: config.defaultBranch, log },
        step.push_forbidden,
      );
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
