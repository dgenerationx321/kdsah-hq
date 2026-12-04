import { existsSync, readFileSync } from "node:fs";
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
import { inputDir, refreshInput, storeAnswers } from "../projects/input.js";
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

/** Every question with the user's answer in full, or the default that applies (the answers file). */
const answersText = (spec: SpecRow, answers: Record<string, string>): string =>
  [
    `# Answers to spec version ${String(spec.version)}`,
    "",
    ...spec.questions.flatMap((q) => {
      const answer = answers[q.id];
      return [
        `## ${q.id}: ${q.question}`,
        "",
        answer ?? `No answer: your suggested default applies — ${q.suggestedDefault}`,
        "",
      ];
    }),
  ].join("\n");

/** The lead's message after approval: where the approved spec and the full answers are, and what next. */
const approvalMessage = (
  spec: SpecRow,
  answers: Record<string, string>,
  answersPath: string | undefined,
): string => {
  const specFile = (spec.path ?? "").replace(/^input\//u, ".hq-input/");
  const short = spec.questions.map((q) => {
    const answer = answers[q.id];
    const text = answer ?? `default (${q.suggestedDefault})`;
    return `${q.id}: ${text.length > 200 ? `${text.slice(0, 199)}…` : text}`;
  });
  const body = [
    `The user approved the spec (${specFile}).`,
    ...(answersPath === undefined
      ? []
      : [`Every answer in full is in ${answersPath}; in short:`, ...short]),
    "Fold the answers into your plan, then plan with create_milestone and create_task, and propose the team.",
    `Your first milestone includes a task that copies the user's documents from .hq-input/ to docs/prd/ and ${specFile} to docs/prd/spec.md, with the answers file beside it.`,
  ].join("\n");
  return body.length > 4000 ? `${body.slice(0, 3999)}…` : body;
};

/**
 * Resolves approval 1 (ADR 0039): approve records `spec.approved` and tells the lead the answers; send
 * back gives the lead the comment. The caller wakes the lead.
 */
export const resolveSpec = (
  home: HqHome,
  projectId: string,
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: SpecDecision,
): void => {
  const spec = waitingSpec(runtime, action);
  const specPath = spec.path;
  if (specPath === undefined) throw new HqError("INTERNAL", "The waiting spec has no file");
  // The answers in full go to a file the lead reads (a message holds at most 4000 characters).
  const answersPath =
    decision.decision === "approve" && spec.questions.length > 0
      ? storeAnswers(home, projectId, spec.version, answersText(spec, decision.answers))
      : undefined;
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
          { type: "spec.approved", path: specPath, actionId: action.id },
          {
            type: "message.sent",
            ...thread,
            fromId: "user",
            toId: "lead",
            kind: "decision",
            body: approvalMessage(spec, decision.answers, answersPath),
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
  // The lead reads the answers file at once.
  const lead = Object.values(runtime.engine.state("agents")).find(
    (a) => a.role === "lead" && a.status !== "stopped",
  );
  if (lead !== undefined) refreshInput(home, projectId, lead.id);
};

/** The current spec for the user to read (§2.3 `GET /api/projects/:id/spec`). */
export const readSpec = (
  home: HqHome,
  projectId: string,
  runtime: ProjectRuntime,
): (SpecRow & { markdown?: string; answers?: string }) | undefined => {
  const spec = runtime.engine.state("spec").current;
  if (spec === undefined) return undefined;
  if (spec.path === undefined) return spec;
  // The answers file of an approved spec, as the lead reads it (ADR 0039, ADR 0052).
  const answersFile = join(inputDir(home, projectId), `answers-${String(spec.version)}.md`);
  const answers =
    spec.status === "approved" && existsSync(answersFile)
      ? { answers: readFileSync(answersFile, "utf8") }
      : {};
  const file = join(home.projectDir(projectId), spec.path);
  if (!existsSync(file)) {
    throw new HqError("NOT_FOUND", `The spec file ${spec.path} is missing from HQ's home`, {
      fix: "Ask the lead to send the spec again.",
    });
  }
  return { ...spec, markdown: readFileSync(file, "utf8"), ...answers };
};
