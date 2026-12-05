import { leadSummary, milestoneFinished, milestonesDue, type MilestoneInput } from "@kdsah-hq/core";
import {
  HqError,
  hqErrorFromZod,
  MilestoneIdSchema,
  SendBackPayloadSchema,
  type ActionRow,
  type HqEvent,
  type MilestoneReviewRow,
  type ResolveDecision,
} from "@kdsah-hq/shared";
import { leadPrompt } from "../agents/hiring.js";
import { newOpaqueId } from "../crypto.js";
import { openTestRun, TEST_RUN_PROMPT } from "../setup/test-run.js";
import type { ProjectRuntime } from "../projects/runtime.js";

export type MilestoneDecision = { decision: "approve" } | { decision: "deny"; comment: string };

const milestoneInput = (runtime: ProjectRuntime): MilestoneInput => {
  const engine = runtime.engine;
  return {
    milestones: engine.state("milestones"),
    tasks: engine.state("tasks"),
    draftTasks: engine.state("draftTasks"),
    planChanges: engine.state("planChanges"),
    milestoneReviews: engine.state("milestoneReviews"),
  };
};

/** True when every piece of work in the milestone is finished (no task reverted or added since). */
export const finishedNow = (runtime: ProjectRuntime, milestoneId: string): boolean =>
  milestoneFinished(milestoneInput(runtime), milestoneId);

/** The summary a lead (re)starts with after a milestone review (ADR 0040). */
export const summaryFor = (runtime: ProjectRuntime): string =>
  leadSummary({ ...milestoneInput(runtime), actions: runtime.engine.state("actions") });

/**
 * What a lead is told when HQ (re)starts it: the spec prompts while the input has no approved spec;
 * after a completed milestone, the summary built from events (§1.9) — so a restart that failed right
 * after approval 4 still brings it; otherwise "carry on".
 */
export const leadStartPrompt = (runtime: ProjectRuntime): string => {
  // The setup test run comes first while it is open (OQ-32, ADR 0067), then the usual prompt.
  const first =
    openTestRun(runtime.engine.state("tasks")) === undefined ? "" : `${TEST_RUN_PROMPT}\n\n`;
  return `${first}${usualPrompt(runtime)}`;
};

const usualPrompt = (runtime: ProjectRuntime): string => {
  const spec = runtime.engine.state("spec").current;
  const status = spec?.status ?? "none";
  const hasInput = (spec?.inputs.length ?? 0) > 0;
  const completed = Object.values(runtime.engine.state("milestones")).some(
    (m) => m.status === "completed",
  );
  if ((status === "approved" || !hasInput) && completed) return summaryFor(runtime);
  return leadPrompt(status, hasInput);
};

/**
 * Milestones whose review is due now (ADR 0040): `milestone.ready` and a message asking the lead for the
 * review. Pure over the projections; the caller records the events and wakes the lead.
 */
export const milestoneReadyEvents = (runtime: ProjectRuntime): HqEvent[] => {
  const due = milestonesDue(milestoneInput(runtime));
  return due.flatMap((id): HqEvent[] => [
    { type: "milestone.ready", milestoneId: MilestoneIdSchema.parse(id) },
    {
      type: "message.sent",
      messageId: newOpaqueId("msg"),
      threadId: newOpaqueId("thr"),
      fromId: "hq",
      toId: "lead",
      kind: "info",
      body: `Every task of milestone ${id} is finished. Write its review with your lead-milestone-review skill (what was built, how to see it, each acceptance criterion with its status) and send it with submit_milestone_review.`,
    },
  ]);
};

/** The review a milestone item belongs to, still waiting for approval 4. */
const waitingReview = (runtime: ProjectRuntime, action: ActionRow): MilestoneReviewRow => {
  const row = Object.values(runtime.engine.state("milestoneReviews")).find(
    (r) => r.actionId === action.id,
  );
  if (row?.status !== "waiting") {
    throw new HqError(
      "CONFLICT",
      `The review of item ${action.id} is no longer waiting for approval`,
    );
  }
  return row;
};

/** A decision on the milestone item (approval 4), checked before the passkey confirmation is spent. */
export const parseMilestoneDecision = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: ResolveDecision,
  payload: unknown,
): MilestoneDecision => {
  const review = waitingReview(runtime, action);
  if (decision === "approve") {
    if (!finishedNow(runtime, review.milestoneId)) {
      throw new HqError(
        "CONFLICT",
        `Milestone ${review.milestoneId} has unfinished work again (a task was reverted or added)`,
        {
          fix: "Send the review back; the lead finishes the work and sends it again.",
        },
      );
    }
    if (payload !== undefined && payload !== null) {
      throw new HqError("VALIDATION_FAILED", "Approving a milestone review takes no payload", {
        fix: 'To ask for changes, send { "decision": "deny", "payload": { "comment": "…" } }.',
      });
    }
    return { decision: "approve" };
  }
  if (decision === "deny") {
    const back = SendBackPayloadSchema.safeParse(payload);
    if (!back.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "Sending back needs a comment", back.error);
    }
    return { decision: "deny", comment: back.data.comment };
  }
  throw new HqError("VALIDATION_FAILED", "A milestone review is approved or sent back");
};

/**
 * Resolves approval 4 (ADR 0040): approve completes the milestone (the next one's tasks may start) and
 * returns the summary the lead restarts with; send back gives the lead the comment.
 */
export const resolveMilestone = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: MilestoneDecision,
): { summary?: string } => {
  const review = waitingReview(runtime, action);
  const thread = { messageId: newOpaqueId("msg"), threadId: newOpaqueId("thr") };
  if (decision.decision === "deny") {
    runtime.store.appendMany(
      [
        {
          type: "action.resolved",
          actionId: action.id,
          resolution: "denied",
          by: "user",
          payload: { comment: decision.comment },
        },
        {
          type: "message.sent",
          ...thread,
          fromId: "user",
          toId: "lead",
          kind: "decision",
          body: `The user sent the review of ${review.milestoneId} back: ${decision.comment.slice(0, 3800)}\nChange it (or plan the missing work) and send it again with submit_milestone_review.`,
        },
      ],
      { actor: "user" },
    );
    return {};
  }
  runtime.store.appendMany(
    [
      { type: "action.resolved", actionId: action.id, resolution: "approved", by: "user" },
      { type: "milestone.completed", milestoneId: review.milestoneId, actionId: action.id },
    ],
    { actor: "user" },
  );
  return { summary: summaryFor(runtime) };
};
