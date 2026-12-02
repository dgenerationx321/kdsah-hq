import { z } from "zod";
import {
  AccessScopeSchema,
  HqError,
  hqErrorFromZod,
  type ActionRow,
  type Clock,
  type HqEvent,
} from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRuntime } from "../projects/runtime.js";

/** `decision: approve` on an access item: how long the grant lasts (§1.7 request flow). */
export const AccessApprovalSchema = z.strictObject({ scope: AccessScopeSchema });

const HOUR_MS = 60 * 60 * 1000;

/** The access request behind an Inbox item (`ref: request:<id>`), pending. */
const pendingRequest = (runtime: ProjectRuntime, action: ActionRow) => {
  const requestId = action.ref?.startsWith("request:") === true ? action.ref.slice(8) : undefined;
  const request =
    requestId === undefined ? undefined : runtime.engine.state("accessRequests")[requestId];
  if (request === undefined) {
    throw new HqError("INTERNAL", `Inbox item ${action.id} has no access request`);
  }
  if (request.status !== "pending") {
    throw new HqError("CONFLICT", `The access request was already ${request.status}`);
  }
  return request;
};

/**
 * Everything that can refuse a decision, checked before the passkey confirmation is spent: the request
 * is still pending, and only domain grants exist in this phase. (`resolveAccess` checks again after
 * the confirmation, for a race with another decision.)
 */
export const checkAccessDecision = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: "approve" | "deny",
): void => {
  const request = pendingRequest(runtime, action);
  if (request.kind !== "domain" && decision === "approve") {
    throw new HqError("CONFLICT", `Granting a ${request.kind} is not available yet`, {
      fix: "Deny it for now; secret and account grants arrive with the sandboxes.",
    });
  }
};

/** Checks an approval's payload before the passkey confirmation is spent. */
export const parseAccessApproval = (payload: unknown): z.infer<typeof AccessApprovalSchema> => {
  const parsed = AccessApprovalSchema.safeParse(payload);
  if (!parsed.success) {
    throw hqErrorFromZod("VALIDATION_FAILED", "Choose how long to allow it", parsed.error, {
      fix: 'Send { "decision": "approve", "payload": { "scope": "hour" | "agent" | "project" } }.',
    });
  }
  return parsed.data;
};

/**
 * The user's decision on an access request (§1.7): approve for one hour, for this agent or for the
 * whole project → `access.granted` (one-hour grants carry their expiry); deny → the item is resolved
 * denied. Either way the agent gets the decision as a message. Domains only in this phase: secrets and
 * accounts arrive with the sandboxes and accounts wiring (P1-11, P1-15).
 */
export const resolveAccess = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: "approve" | "deny",
  approval: z.infer<typeof AccessApprovalSchema> | undefined,
  clock: Clock,
): { agentId: string } => {
  checkAccessDecision(runtime, action, decision);
  const request = pendingRequest(runtime, action);
  const what = `${request.kind} ${request.value}`;
  const events: HqEvent[] = [];
  let body: string;
  if (decision === "approve") {
    const scope = approval?.scope ?? "hour";
    const expiresAt =
      scope === "hour" ? new Date(clock.now().getTime() + HOUR_MS).toISOString() : undefined;
    events.push({
      type: "access.granted",
      grantId: newOpaqueId("grant"),
      requestId: request.id,
      kind: request.kind,
      value: request.value,
      scope,
      ...(scope === "project" ? {} : { agentId: request.agentId }),
      ...(expiresAt === undefined ? {} : { expiresAt }),
    });
    events.push({
      type: "action.resolved",
      actionId: action.id,
      resolution: "approved",
      by: "user",
      payload: { scope },
    });
    body =
      scope === "hour"
        ? `The user allowed ${what} for one hour (until ${expiresAt ?? ""}).`
        : scope === "agent"
          ? `The user allowed ${what} for you.`
          : `The user allowed ${what} for the whole project.`;
  } else {
    events.push({ type: "action.resolved", actionId: action.id, resolution: "denied", by: "user" });
    body = `The user did not allow ${what}. Find another way, or ask with ask_user why it is needed.`;
  }
  events.push({
    type: "message.sent",
    messageId: newOpaqueId("msg"),
    threadId: newOpaqueId("thr"),
    fromId: "user",
    toId: request.agentId,
    kind: "decision",
    body,
  });
  runtime.store.appendMany(events, { actor: "user" });
  return { agentId: request.agentId };
};
