import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HqError,
  hqErrorFromZod,
  SendBackPayloadSchema,
  SpecApprovalPayloadSchema,
  type ActionRow,
  type HqEvent,
  type ResolveDecision,
  type SpecRow,
} from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { HqHome } from "../home.js";
import type { ProjectRuntime } from "../projects/runtime.js";

export type SpecDecision =
  { decision: "approve"; answers: Record<string, string> } | { decision: "deny"; comment: string };

/** The spec item's spec, still waiting for approval 1. */
const waitingSpec = (runtime: ProjectRuntime, action: ActionRow): SpecRow => {
  const spec = runtime.engine.state("spec").current;
  if (spec?.actionId !== action.id || spec.status !== "waiting" || spec.path === undefined) {
    throw new HqError(
      "CONFLICT",
      `The spec of item ${action.id} is no longer waiting for approval`,
    );
  }
  return spec;
};

/**
 * A decision on the spec item (approval 1, ADR 0039), checked before the passkey confirmation is spent:
 * approve with answers to the spec's questions (unanswered ones take their suggested default), or send
 * it back with a comment.
 */
export const parseSpecDecision = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: ResolveDecision,
  payload: unknown,
): SpecDecision => {
  const spec = waitingSpec(runtime, action);
  if (decision === "approve") {
    const parsed = SpecApprovalPayloadSchema.safeParse(payload ?? {});
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The answers are not valid", parsed.error);
    }
    const asked = new Set(spec.questions.map((q) => q.id));
    const unknown = Object.keys(parsed.data.answers).filter((id) => !asked.has(id));
    if (unknown.length > 0) {
      throw new HqError("VALIDATION_FAILED", `The spec asks no question ${unknown.join(", ")}`, {
        fix: `Answer only ${[...asked].join(", ") || "nothing (it asks no questions)"}.`,
      });
    }
    return { decision: "approve", answers: parsed.data.answers };
  }
  if (decision === "deny") {
    const back = SendBackPayloadSchema.safeParse(payload);
    if (!back.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "Sending back needs a comment", back.error);
    }
    return { decision: "deny", comment: back.data.comment };
  }
  throw new HqError("VALIDATION_FAILED", "A spec is approved (with answers) or sent back");
};

/** The lead's message after approval: every question with the user's answer or the default. */
const approvalMessage = (spec: SpecRow, answers: Record<string, string>): string => {
  const lines = spec.questions.map((q) => {
    const answer = answers[q.id];
    return answer === undefined
      ? `${q.id}: your suggested default applies (${q.suggestedDefault})`
      : `${q.id}: ${answer}`;
  });
  const body = [
    "The user approved the spec.",
    ...(lines.length === 0 ? [] : ["Answers:", ...lines]),
    "Fold the answers into your plan, then plan with create_milestone and create_task, and propose the team. Your first milestone includes a task that adds the user's documents and the approved spec (both in .hq-input/) to docs/prd/.",
  ].join("\n");
  return body.length > 4000 ? `${body.slice(0, 3999)}…` : body;
};

/**
 * Resolves approval 1 (ADR 0039): approve records `spec.approved` and tells the lead the answers; send
 * back gives the lead the comment. The caller wakes the lead.
 */
export const resolveSpec = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: SpecDecision,
): void => {
  const spec = waitingSpec(runtime, action);
  const thread = { messageId: newOpaqueId("msg"), threadId: newOpaqueId("thr") };
  const events: HqEvent[] =
    decision.decision === "approve"
      ? [
          {
            type: "action.resolved",
            actionId: action.id,
            resolution: "approved",
            by: "user",
            payload: { answers: decision.answers },
          },
          { type: "spec.approved", path: spec.path ?? "", actionId: action.id },
          {
            type: "message.sent",
            ...thread,
            fromId: "user",
            toId: "lead",
            kind: "decision",
            body: approvalMessage(spec, decision.answers),
          },
        ]
      : [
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
            body: `The user sent the spec back: ${decision.comment.slice(0, 3800)}\nChange the spec and send it again with submit_spec.`,
          },
        ];
  runtime.store.appendMany(events, { actor: "user" });
};

/** The current spec for the user to read (§2.3 `GET /api/projects/:id/spec`). */
export const readSpec = (
  home: HqHome,
  projectId: string,
  runtime: ProjectRuntime,
): (SpecRow & { markdown?: string }) | undefined => {
  const spec = runtime.engine.state("spec").current;
  if (spec === undefined) return undefined;
  if (spec.path === undefined) return spec;
  const markdown = readFileSync(join(home.projectDir(projectId), spec.path), "utf8");
  return { ...spec, markdown };
};
