import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { submitMilestoneReview, type SubmitMilestoneReviewInput } from "@kdsah-hq/shared";
import { finishedNow } from "../../actions/milestone.js";
import { newOpaqueId } from "../../crypto.js";
import { inputDir } from "../../projects/input.js";
import { ok, parseInput, refused, type Guard, type ToolContext } from "./common.js";

/**
 * `submit_milestone_review` (lead; OQ-19, ADR 0040): the review of a milestone HQ asked for (every task
 * finished), stored in HQ's home, becomes the milestone item (approval 4).
 */
export const registerMilestoneTools = (
  server: McpServer,
  ctx: ToolContext,
  guarded: Guard,
): void => {
  const { agent, runtime, projectId } = ctx.caller;

  server.registerTool(
    "submit_milestone_review",
    {
      description:
        "Lead only: sends the review of a milestone whose tasks are all finished (what was built, how to see it, each acceptance criterion with its status) for the user's approval (approval 4).",
      inputSchema: submitMilestoneReview.shape,
    },
    guarded("submit_milestone_review", (args: SubmitMilestoneReviewInput) => {
      const input = parseInput(submitMilestoneReview, args, "submit_milestone_review");
      const id = input.milestoneId;
      const milestone = runtime.engine.state("milestones")[id];
      const review = runtime.engine.state("milestoneReviews")[id];
      if (milestone === undefined) {
        return refused(
          `Milestone ${id} is not in the approved plan`,
          "Call read_plan to see the milestones.",
        );
      }
      if (review === undefined) {
        return refused(
          `Milestone ${id} still has work to finish, so its review is not due`,
          "HQ tells you when every task of the milestone is finished.",
        );
      }
      if (review.status === "waiting") {
        return refused(`The review of ${id} is already waiting for the user's approval`);
      }
      if (review.status === "approved")
        return refused(`Milestone ${id} is already reviewed and completed`);
      if (!finishedNow(runtime, id)) {
        return refused(
          `Milestone ${id} has unfinished work (a task was added or reverted)`,
          "Finish it first; HQ asks you again when every task is done.",
        );
      }
      if (ctx.home === undefined) return refused("HQ cannot store the review here");
      const version = review.version + 1;
      const dir = inputDir(ctx.home, projectId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const name = `review-${id}-${String(version)}.md`;
      writeFileSync(join(dir, name), input.markdown, { mode: 0o600 });
      const actionId = newOpaqueId("act");
      const body =
        input.markdown.length > 10_000
          ? `${input.markdown.slice(0, 9_960)}\n… (the full review is in HQ)`
          : input.markdown;
      runtime.store.appendMany(
        [
          {
            type: "milestone.review.submitted",
            milestoneId: id,
            version,
            path: `input/${name}`,
            sha256: createHash("sha256").update(input.markdown).digest("hex"),
            actionId,
          },
          {
            type: "action.created",
            actionId,
            kind: "milestone",
            title: `Review milestone ${id}: ${milestone.title}`.slice(0, 200),
            body,
            agentId: agent.id,
            ref: `milestone:${id}`,
          },
        ],
        { actor: agent.id },
      );
      return ok({
        recorded: "submitted",
        milestoneId: id,
        version,
        message: "Sent to the user for the milestone review. Their decision comes as a message.",
      });
    }),
  );
};
