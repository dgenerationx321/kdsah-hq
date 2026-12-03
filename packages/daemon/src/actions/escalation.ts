import { eventsForGates } from "@kdsah-hq/core";
import {
  EscalationPayloadSchema,
  GateKindSchema,
  HqError,
  JsonValueSchema,
  hqErrorFromZod,
  type ActionRow,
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

/** The steps from where a task is to `ready_to_merge` (each a legal move, §2.1). */
const TO_MERGE: Partial<Record<TaskStatus, TaskStatus[]>> = {
  in_progress: ["checks", "gates", "ready_to_merge"],
  checks: ["gates", "ready_to_merge"],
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
  const { task } = escalated(runtime, action);
  if (parsed.data.choice === "merge_anyway" && TO_MERGE[task.status] === undefined) {
    throw new HqError(
      "CONFLICT",
      `Task ${task.id} is ${task.status}, so it cannot go to merge now`,
      {
        fix: "Wait until its PR is open again, or send it back or abandon it.",
      },
    );
  }
  return parsed.data;
};

const message = (toId: string, body: string): HqEvent => ({
  type: "message.sent",
  messageId: newOpaqueId("msg"),
  threadId: newOpaqueId("thr"),
  fromId: "user",
  toId: toId as never,
  kind: "decision",
  body: body.slice(0, 4000),
});

/**
 * Resolves an escalation (ADR 0041): send back resets the gate's rounds and gives the author and the
 * lead the note; merge anyway moves the task to the merge item (approval 3 still merges it), recorded
 * as the user overriding the gate; abandon cancels the task (its branch is kept). Returns the agents to
 * wake.
 */
export const resolveEscalation = (
  runtime: ProjectRuntime,
  action: ActionRow,
  choice: EscalationPayload,
): string[] => {
  const { task, prNumber, gate } = escalated(runtime, action);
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
    for (const [i, to] of (TO_MERGE[task.status] ?? []).entries()) {
      const from = i === 0 ? task.status : (TO_MERGE[task.status] ?? [])[i - 1];
      if (from !== undefined) events.push({ type: "task.status", taskId: task.id, from, to });
    }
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
    tell(
      `The user abandoned task ${task.id} after its PR kept failing the ${label} gate; its branch is kept.${choice.note === undefined ? "" : ` ${choice.note}`}`,
    );
  }
  runtime.store.appendMany(events, { actor: "user" });
  return author === undefined ? [] : [author];
};
