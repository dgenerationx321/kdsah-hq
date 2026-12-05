import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HqError, openPr, type GitProvider, type OpenPrInput, type PR } from "@kdsah-hq/shared";
import { currentTask } from "../../agents/identify.js";
import { guardAsync, ok, parseInput, type ToolContext } from "./common.js";

/** `[M1-T07] Cart page`: the task id in front, as HQ links PRs to tasks (§1.11). */
export const prTitle = (taskId: string, title: string): string => {
  const rest = title.replace(/^\[M\d+-T\d+\]\s*/u, "").trim();
  return `[${taskId}] ${rest === "" ? taskId : rest}`;
};

/**
 * This attempt's PR on the branch: the one HQ linked to the task, else an open one. A merged or closed PR
 * of an earlier attempt (a reverted task works on a branch of the same name) is not this attempt's.
 */
const current = async (
  provider: GitProvider,
  branch: string,
  linked: number | undefined,
): Promise<PR | undefined> => {
  const prs =
    provider.pullRequestsForBranch === undefined
      ? (await provider.listPullRequests()).filter((pr) => pr.branch === branch)
      : await provider.pullRequestsForBranch(branch);
  return prs.find((pr) => pr.number === linked) ?? prs.find((pr) => pr.state === "open");
};

/** One open_pr at a time per branch: a retried call waits for the first instead of racing it. */
const inFlight = new Map<string, Promise<{ pr: PR; existed: boolean }>>();
const openOnce = async (
  key: string,
  work: () => Promise<{ pr: PR; existed: boolean }>,
): Promise<{ pr: PR; existed: boolean }> => {
  const running = inFlight.get(key);
  if (running !== undefined) {
    const { pr } = await running;
    return { pr, existed: true };
  }
  const promise = work();
  inFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(key);
  }
};

/**
 * `open_pr` (ADR 0066): agents push their task branch with HQ's credential helper but hold no provider
 * token, so HQ opens the pull request for them — only for the caller's own task, only from that task's
 * branch, never twice for one branch. Merging stays the user's (approval 3).
 */
export const registerPrTools = (server: McpServer, ctx: ToolContext): void => {
  const { caller } = ctx;
  const { agent, runtime } = caller;
  const guarded = guardAsync(ctx);

  server.registerTool(
    "open_pr",
    {
      description:
        "Opens the pull request (merge request on GitLab) for your current task from its branch, once you have pushed it. HQ adds the task id to the title. Calling it again returns the existing one.",
      inputSchema: openPr.shape,
    },
    guarded("open_pr", async (raw: OpenPrInput) => {
      const args = parseInput(openPr, raw, "open_pr");
      const task = currentTask(caller);
      if (task?.id !== args.taskId || task.status === "assigned") {
        throw new HqError("FORBIDDEN", `Task ${args.taskId} is not the task you are working on`, {
          fix: "Call get_my_task to see your current task.",
        });
      }
      const branch = task.branch;
      if (branch === undefined) {
        throw new HqError("CONFLICT", "Your task has no branch yet", {
          fix: "Call get_my_task, work on the branch it names, push it, then open the PR.",
        });
      }
      const provider = ctx.provider?.();
      if (provider === undefined) {
        throw new HqError("CONFLICT", "HQ cannot open pull requests for this project right now", {
          fix: "Tell the lead with send_message; the user may need to connect a repository token.",
        });
      }
      const pr = await openOnce(`${caller.projectId}/${branch}`, async () => {
        const existing = await current(provider, branch, task.prNumber);
        if (existing !== undefined) return { pr: existing, existed: true };
        try {
          const created = await provider.createPullRequest({
            branch,
            title: prTitle(task.id, args.title),
            body: `${args.body.trim()}\n\nHQ-Task: ${task.id}`.trim(),
          });
          return { pr: created, existed: false };
        } catch (error) {
          // Opened meanwhile (another call, a lost answer): the provider refuses a second; that one is it.
          const now = await current(provider, branch, task.prNumber);
          if (now !== undefined) return { pr: now, existed: true };
          throw error;
        }
      });
      if (pr.existed) {
        return ok({ number: pr.pr.number, url: pr.pr.url, state: pr.pr.state, existed: true });
      }
      runtime.store.append(
        {
          type: "tool.used",
          agentId: agent.id,
          taskId: task.id,
          tool: "open_pr",
          target: `#${String(pr.pr.number)}`,
        },
        { actor: agent.id },
      );
      ctx.reconcile?.();
      return ok({ number: pr.pr.number, url: pr.pr.url, state: pr.pr.state, existed: false });
    }),
  );
};
