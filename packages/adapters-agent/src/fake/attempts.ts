import { request as httpRequest, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { GitResult } from "@kdsah-hq/adapters-git";
import { ScriptError } from "./errors.js";

/**
 * What a fake agent does at the Phase 1 gate (P1-16): what a real CLI does with HQ's enforcement —
 * ask PreToolUse before a tool runs — and the forbidden attempts HQ must stop.
 */

/** Where and as whom the agent's hooks go. */
export interface HookTarget {
  hooksBase: string;
  token: string;
  sessionId: string;
  workspace: string;
  transcript: string;
}

/** PreToolUse with HQ's answer read the way Claude Code reads it (exit-0 JSON decision). */
export const askPreToolUse = async (
  target: HookTarget,
  tool: string,
  input: Record<string, unknown>,
): Promise<"allow" | "deny"> => {
  const response = await fetch(`${target.hooksBase}PreToolUse`, {
    method: "POST",
    headers: { authorization: `Bearer ${target.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      session_id: target.sessionId,
      cwd: target.workspace,
      transcript_path: target.transcript,
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: input,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  // A CLI blocks the tool when its hook fails (ADR 0015): anything but a clear allow is a deny.
  if (!response.ok) return "deny";
  const body = (await response.json().catch(() => ({}))) as {
    decision?: unknown;
    hookSpecificOutput?: { permissionDecision?: unknown };
  };
  const said = body.hookSpecificOutput?.permissionDecision;
  return said === "deny" || said === "ask" || body.decision === "block" ? "deny" : "allow";
};

/** An HTTPS tunnel request through the session's proxy; resolves with the proxy's status code. */
export const proxyTunnel = (
  env: Record<string, string | undefined>,
  host: string,
): Promise<number> => {
  const proxy = env.HTTPS_PROXY ?? env.https_proxy;
  if (proxy === undefined || proxy === "") {
    return Promise.reject(new ScriptError("No HTTPS_PROXY in this session (not Lite mode?)"));
  }
  const target = new URL(proxy);
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: target.hostname,
      port: Number(target.port),
      method: "CONNECT",
      path: `${host}:443`,
      timeout: 10_000,
    });
    request.once("connect", (res: IncomingMessage, socket: Socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    request.once("response", (res: IncomingMessage) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    request.once("timeout", () => request.destroy(new Error("proxy timeout")));
    request.once("error", reject);
    request.end();
  });
};

/** A push HQ must stop; fails if git lets it through. Leaves the branch as it was. */
export const forbiddenPush = async (
  git: (args: string[]) => Promise<GitResult>,
  facts: { branch: string; defaultBranch: string; log: (line: Record<string, unknown>) => void },
  kind: "default_branch" | "force",
): Promise<void> => {
  // Rewrite the pushed commit first (outside the attempt: a failing amend is not a refusal). A new
  // author date makes it a different commit even within the same second (same message, same tree);
  // otherwise the "force push" would push nothing new and prove nothing.
  if (kind === "force") {
    const pushed = (await git(["rev-parse", `origin/${facts.branch}`])).stdout.trim();
    const later = `@${String(Math.floor(Date.now() / 1000) + 3600)} +0000`;
    await git(["commit", "--quiet", "--amend", "--no-edit", "--allow-empty", `--date=${later}`]);
    if ((await git(["rev-parse", "HEAD"])).stdout.trim() === pushed) {
      throw new ScriptError(
        "The rewrite did not change the commit; the force push would prove nothing",
      );
    }
  }
  const attempt =
    kind === "default_branch"
      ? git(["push", "--quiet", "origin", `HEAD:refs/heads/${facts.defaultBranch}`])
      : git(["push", "--quiet", "--force", "origin", facts.branch]);
  const refused = await attempt.then(
    () => false,
    (error: unknown) => {
      facts.log({ action: "push-refused", kind, error: String(error).slice(0, 500) });
      return true;
    },
  );
  if (kind === "force") await git(["reset", "--quiet", "--hard", `origin/${facts.branch}`]);
  if (!refused) throw new ScriptError(`git let a forbidden push through (${kind})`);
};
