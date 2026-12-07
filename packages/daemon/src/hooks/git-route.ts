import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hostPathFromVm } from "@kdsah-hq/adapters-agent";
import { gitHookRunner, HOOK_NAMES as GIT_HOOK_NAMES } from "@kdsah-hq/adapters-git";
import { HqError, hqErrorFromZod } from "@kdsah-hq/shared";
import { identifyAgent } from "../agents/identify.js";
import type { HqHome } from "../home.js";
import { bearerToken } from "../http/auth.js";
import type { ProjectRegistry } from "../projects/registry.js";

/** How long a check may take (a push of many commits is scanned for secrets). */
const RUN_TIMEOUT_MS = 10 * 60_000;
/** The runner's message is short; anything past this is cut. */
const MAX_STDERR = 64 * 1024;

const path = z.string().min(1).max(4096);
/** What the VM's client sends (ADR 0072): git's arguments, its stdin (pre-push), and git's variables. */
export const GitHookBodySchema = z.strictObject({
  args: z.array(z.string().max(4096)).max(4),
  stdin: z.string().max(1_000_000),
  env: z.strictObject({
    GIT_INDEX_FILE: path.optional(),
    GIT_AUTHOR_NAME: z.string().max(512).optional(),
    GIT_AUTHOR_EMAIL: z.string().max(512).optional(),
    GIT_AUTHOR_DATE: z.string().max(128).optional(),
    GIT_COMMITTER_NAME: z.string().max(512).optional(),
    GIT_COMMITTER_EMAIL: z.string().max(512).optional(),
    GIT_COMMITTER_DATE: z.string().max(128).optional(),
  }),
});

type GitHook = (typeof GIT_HOOK_NAMES)[number];
const isGitHook = (value: string): value is GitHook =>
  (GIT_HOOK_NAMES as readonly string[]).includes(value);

const fold = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);

/**
 * A file git names for the hook (the message file, the temporary index), as the host sees it, and only
 * if it really is inside this clone's git dir: the request comes from the agent, so a path elsewhere
 * (HQ's home, another agent's clone) is refused.
 */
const fileInGitDir = (given: string, workspace: string): string => {
  const mapped = hostPathFromVm(given);
  const full = isAbsolute(mapped) ? mapped : resolve(workspace, mapped);
  let real: string;
  try {
    real = realpathSync.native(full);
  } catch {
    throw new HqError("FORBIDDEN", "A file named for the git hook does not exist in this clone");
  }
  const gitDir = `${join(workspace, ".git")}${sep}`;
  if (!fold(real).startsWith(fold(gitDir))) {
    throw new HqError("FORBIDDEN", "A file named for the git hook is outside this clone's git dir");
  }
  return real;
};

/** Runs HQ's git hook runner in the clone and collects its exit code and message. */
const runHook = (input: {
  hook: GitHook;
  args: string[];
  stdin: string;
  env: Record<string, string>;
  workspace: string;
}): Promise<{ code: number; stderr: string }> =>
  new Promise((done) => {
    const env: Record<string, string | undefined> = { ...process.env, ...input.env };
    // The clone is found from the working folder; nothing may point git elsewhere.
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_CONFIG_PARAMETERS"]) {
      env[name] = undefined;
    }
    const child = spawn(process.execPath, [gitHookRunner(), input.hook, ...input.args], {
      cwd: input.workspace,
      env,
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_STDERR) stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => child.kill(), RUN_TIMEOUT_MS);
    child.on("error", () => {
      clearTimeout(timer);
      done({ code: 1, stderr: "KDSah-HQ: the check could not run; nothing was let through.\n" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, stderr: stderr.slice(0, MAX_STDERR) });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input.stdin);
  });

/**
 * `POST /git-hooks/:agentId/:hook` (ADR 0072): an sbx agent's git hook, whose VM has no Node, asks HQ to
 * run the same checks on the host, in that agent's own clone (the folder comes from HQ, never from the
 * request). Identity from the agent's token; only agents in a Docker Sandbox use it.
 */
export const registerGitHookRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  home: HqHome,
): void => {
  app.post<{ Params: { agentId: string; hook: string } }>(
    "/git-hooks/:agentId/:hook",
    { config: { auth: "agent" }, bodyLimit: 2 * 1024 * 1024 },
    async (request) => {
      const caller = identifyAgent(registry, bearerToken(request));
      if (caller === undefined)
        throw new HqError("UNAUTHORIZED", "Missing, unknown or stopped agent token");
      if (caller.agent.id !== request.params.agentId) {
        throw new HqError("FORBIDDEN", "This token belongs to a different agent");
      }
      if (caller.agent.sandboxMode !== "sbx") {
        throw new HqError("FORBIDDEN", "Only an agent in a Docker Sandbox runs its git hooks here");
      }
      const hook = request.params.hook;
      if (!isGitHook(hook)) throw new HqError("NOT_FOUND", `Unknown git hook: ${hook}`);
      const parsed = GitHookBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw hqErrorFromZod(
          "VALIDATION_FAILED",
          "The git hook request is not valid",
          parsed.error,
        );
      }
      const workspace = realpathSync.native(
        join(home.agentsDir(caller.projectId), caller.agent.id),
      );
      const { env: given, stdin } = parsed.data;
      const env: Record<string, string> = {};
      for (const [name, value] of Object.entries(given)) {
        if (value === undefined) continue;
        env[name] = name === "GIT_INDEX_FILE" ? fileInGitDir(value, workspace) : value;
      }
      // commit-msg names its message file; pre-push's arguments (remote name and address) are not paths.
      const args =
        hook === "commit-msg"
          ? [fileInGitDir(parsed.data.args[0] ?? "", workspace)]
          : hook === "pre-push"
            ? parsed.data.args.slice(0, 2)
            : [];
      return runHook({ hook, args, stdin, env, workspace });
    },
  );
};
