import { eventsForGates } from "@kdsah-hq/core";
import {
  EscalationPayloadSchema,
  GateKindSchema,
  HqError,
  hqErrorFromZod,
  JsonValueSchema,
  type ActionRow,
  type AgentId,
  type EscalationPayload,
  type GateKind,
  type HqEvent,
  type IdGen,
  type ResolveDecision,
  type TaskRow,
  type TaskStatus,
} from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRuntime } from "../projects/runtime.js";

const ids: IdGen = { next: () => newOpaqueId("hq") };

const LABEL: Record<GateKind, string> = {
  checks: "checks",
  qa: "QA",
  security: "Security",
  review: "Review",
};

/**
 * The steps from where a task is to `ready_to_merge` (each a legal move, §2.1). Never from `checks`:
 * the newest push must have passed HQ's checks first (ADR 0029 §4).
 */
const TO_MERGE: Partial<Record<TaskStatus, TaskStatus[]>> = {
  in_progress: ["checks", "gates", "ready_to_merge"],
  gates: ["ready_to_merge"],
  ready_to_merge: [],
};

interface Escalated {
  task: TaskRow;
  prNumber: number;
  gate: GateKind;
}

/** The task, PR and gate an escalation item is about, while the task can still be decided. */
const escalated = (runtime: ProjectRuntime, action: ActionRow): Escalated => {
  const task =
    action.taskId === undefined ? undefined : runtime.engine.state("tasks")[action.taskId];
  const gate = GateKindSchema.safeParse(action.ref?.split(":")[1]);
  if (task === undefined || action.prNumber === undefined || !gate.success) {
    throw new HqError("INTERNAL", `Escalation ${action.id} is missing its task, PR or gate`);
  }
  if (task.status === "done" || task.status === "cancelled" || task.status === "reverted") {
    throw new HqError("CONFLICT", `Task ${task.id} is already ${task.status}`, {
      fix: "Nothing is left to decide; the item can be dismissed.",
    });
  }
  return { task, prNumber: action.prNumber, gate: gate.data };
};

/**
 * Why "merge anyway" cannot happen now, if it cannot (ADR 0041): the user overrides one gate, never HQ's
 * checks or another gate — the newest push must have passed the checks, and no other gate may have
 * failed on it; the task must be where a merge can follow.
 */
const mergeBlocker = (runtime: ProjectRuntime, e: Escalated): HqError | undefined => {
  const { task, prNumber, gate } = e;
  if (TO_MERGE[task.status] === undefined) {
    return new HqError(
      "CONFLICT",
      `Task ${task.id} is ${task.status}, so it cannot go to merge now`,
      {
        fix: "Decide again once its newest push has been checked, or send it back or abandon it.",
      },
    );
  }
  const pr = runtime.engine.state("pullRequests")[String(prNumber)];
  const runs = Object.values(runtime.engine.state("gateRuns")).filter(
    (r) => r.prNumber === prNumber,
  );
  const lastChecks = runs
    .filter((r) => r.gate === "checks" && r.status !== "running")
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .at(-1);
  if (pr === undefined || pr.checkedSha !== pr.headSha || lastChecks?.status !== "passed") {
    return new HqError(
      "CONFLICT",
      `PR #${String(prNumber)}'s newest push has not passed HQ's checks`,
      { fix: "Decide again when it has; merge anyway overrides a gate, never the checks." },
    );
  }
  const otherFailed = runs.find(
    (r) =>
      r.gate !== gate &&
      r.gate !== "checks" &&
      r.status === "failed" &&
      r.reset !== true &&
      r.headSha === pr.headSha,
  );
  if (otherFailed !== undefined) {
    return new HqError(
      "CONFLICT",
      `PR #${String(prNumber)}'s newest push also failed the ${LABEL[otherFailed.gate]} gate`,
      { fix: "Merge anyway overrides only the escalated gate; send it back instead." },
    );
  }
  return undefined;
};

/**
 * A decision on an escalation item (ADR 0041, OQ-22), checked before the passkey confirmation is spent:
 * `answer` with `{ choice: send_back, note } | { choice: merge_anyway } | { choice: abandon, note? }`.
 */
export const parseEscalationDecision = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: ResolveDecision,
  payload: unknown,
): EscalationPayload => {
  if (decision !== "answer") {
    throw new HqError("VALIDATION_FAILED", "An escalation is answered with a choice", {
      fix: 'Send { "decision": "answer", "payload": { "choice": "send_back", "note": "…" } }, or choice merge_anyway or abandon.',
    });
  }
  const parsed = EscalationPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw hqErrorFromZod("VALIDATION_FAILED", "The choice is not valid", parsed.error);
  }
  const subject = escalated(runtime, action);
  if (parsed.data.choice === "merge_anyway") {
    const blocker = mergeBlocker(runtime, subject);
    if (blocker !== undefined) throw blocker;
  }
  return parsed.data;
};

const message = (toId: AgentId | "lead", body: string): HqEvent => ({
  type: "message.sent",
  messageId: newOpaqueId("msg"),
  threadId: newOpaqueId("thr"),
  fromId: "user",
  toId,
  kind: "decision",
  body: body.slice(0, 4000),
});

/** Ends a PR's review runs still open (merge anyway, abandon) and tells their gate agents to drop them. */
const endReviews = (runtime: ProjectRuntime, prNumber: number, why: string): HqEvent[] => {
  const running = Object.values(runtime.engine.state("gateRuns")).filter(
    (r) => r.prNumber === prNumber && r.status === "running",
  );
  if (running.length === 0) return [];
  return [
    { type: "gate.cancelled", prNumber },
    ...running.flatMap((r) =>
      r.agentId === undefined
        ? []
        : [message(r.agentId, `Stop reviewing PR #${String(prNumber)}: ${why}`)],
    ),
  ];
};

/**
 * Resolves an escalation (ADR 0041), deciding again on the state after the passkey check: send back
 * resets the gate's rounds and gives the author and the lead the note; merge anyway resets the rounds too
 * and moves the task to its merge item (approval 3 still merges it), recorded as the user overriding the
 * gate; abandon cancels the task (its branch is kept) and withdraws its merge item. Returns the agents to
 * wake.
 */
export const resolveEscalation = (
  runtime: ProjectRuntime,
  action: ActionRow,
  choice: EscalationPayload,
): string[] => {
  const subject = escalated(runtime, action);
  const { task, prNumber, gate } = subject;
  const label = LABEL[gate];
  const author = task.assignee;
  const events: HqEvent[] = [
    {
      type: "action.resolved",
      actionId: action.id,
      resolution: "answered",
      by: "user",
      payload: JsonValueSchema.parse(choice),
    },
  ];
  const tell = (body: string): void => {
    if (author !== undefined) events.push(message(author, body));
    events.push(message("lead", body));
  };
  if (choice.choice === "send_back") {
    events.push({ type: "gate.reset", prNumber, gate });
    tell(
      `The user looked at PR #${String(prNumber)} (task ${task.id}), which kept failing the ${label} gate, and sent it back: ${choice.note}\nIts ${label} rounds start again.`,
    );
  } else if (choice.choice === "merge_anyway") {
    const blocker = mergeBlocker(runtime, subject);
    if (blocker !== undefined) throw blocker;
    const steps = TO_MERGE[task.status] ?? [];
    steps.forEach((to, i) => {
      const from = i === 0 ? task.status : steps[i - 1];
      if (from !== undefined) events.push({ type: "task.status", taskId: task.id, from, to });
    });
    // Rounds start again too, so if the merge is denied and the gate fails again, the lead and the user
    // hear about it at the usual limits.
    events.push({ type: "gate.reset", prNumber, gate });
    events.push(...endReviews(runtime, prNumber, "the user chose to merge it as it is."));
    events.push(
      ...eventsForGates(
        { ...task, status: "ready_to_merge" },
        [],
        runtime.engine.state("actions"),
        ids,
      ),
    );
    tell(
      `The user chose to merge PR #${String(prNumber)} (task ${task.id}) despite the ${label} gate; it now waits in the merge item. Stop working on it.`,
    );
  } else {
    events.push({
      type: "task.status",
      taskId: task.id,
      from: task.status,
      to: "cancelled",
      reason: `Abandoned by the user after the ${label} gate kept failing`,
    });
    events.push(...endReviews(runtime, prNumber, "the user abandoned its task."));
    for (const item of Object.values(runtime.engine.state("actions"))) {
      if (item.kind === "merge" && item.status === "open" && item.taskId === task.id) {
        events.push({
          type: "action.resolved",
          actionId: item.id,
          resolution: "denied",
          by: "user",
          payload: { reason: "task abandoned" },
        });
      }
    }
    tell(
      `The user abandoned task ${task.id} after its PR kept failing the ${label} gate; its branch is kept.${choice.note === undefined ? "" : ` ${choice.note}`}`,
    );
  }
  runtime.store.appendMany(events, { actor: "user" });
  return author === undefined ? [] : [author];
};
