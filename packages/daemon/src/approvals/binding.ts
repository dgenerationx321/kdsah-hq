import { createHash } from "node:crypto";
import { HqError, type ActionRow } from "@kdsah-hq/shared";
import type { ProjectRuntime } from "../projects/runtime.js";
import type { ApprovalBinding } from "./approval-service.js";

/** JSON with object keys sorted, so the same payload always hashes the same. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return value === undefined ? "null" : JSON.stringify(value);
};

export const payloadHash = (payload: unknown): string =>
  createHash("sha256")
    .update(canonical(payload ?? null))
    .digest("hex");

/** The open Inbox item, or the error the actions route gives for it. */
export const openAction = (runtime: ProjectRuntime, actionId: string): ActionRow => {
  const action = runtime.engine.state("actions")[actionId];
  if (action === undefined) throw new HqError("NOT_FOUND", `Inbox item ${actionId} does not exist`);
  if (action.status !== "open")
    throw new HqError("CONFLICT", `Inbox item ${action.id} is already resolved`);
  return action;
};

/**
 * What a passkey confirmation of one decision covers (ADR 0011): the item, the decision, a hash of
 * the payload and, for a merge, the PR head HQ checked — so it cannot be reused for other content.
 */
export const actionBinding = (
  projectId: string,
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: string,
  payload: unknown,
): Extract<ApprovalBinding, { kind: "action" }> => {
  const head =
    action.kind === "merge" && action.prNumber !== undefined
      ? runtime.engine.state("pullRequests")[String(action.prNumber)]?.headSha
      : undefined;
  return {
    kind: "action",
    projectId,
    actionId: action.id,
    decision,
    payloadHash: payloadHash(payload),
    ...(head === undefined ? {} : { head }),
  };
};
