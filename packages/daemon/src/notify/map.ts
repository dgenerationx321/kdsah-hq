import type { Notification, StoredEvent } from "@kdsah-hq/shared";

/** The project a notification is about, as the user knows it. */
export interface NotifyProject {
  id: string;
  name: string;
  status: "active" | "paused";
}

/** The event types that can become a notification (checked before anything else is read). */
export const SENT_TYPES: ReadonlySet<string> = new Set([
  "action.created",
  "milestone.completed",
  "budget.warning",
  "ratelimit.paused",
]);

const path = (projectId: string, screen: string): string =>
  `/p/${encodeURIComponent(projectId)}/${screen}`;

/**
 * Which events reach the user away from the browser (§1.18 "Sent"; ADR 0063), and how they read:
 * - an Inbox item (Needs you), linked to that item in the Inbox; a gate that keeps failing and the watchdog's
 *   escalations are their own kinds (`ref` says which); a budget item is left to the budget warning;
 * - a milestone done, linked to the Plan;
 * - a budget warning (80 % and 100 %), linked to the Cost screen;
 * - a rate-limit pause, linked to the Team screen.
 * Anything else is not sent.
 */
export const notificationFor = (
  e: StoredEvent,
  project: NotifyProject,
): Notification | undefined => {
  const base = { projectId: project.id, projectName: project.name, projectStatus: project.status };
  switch (e.type) {
    case "action.created": {
      if (e.kind === "budget") return undefined;
      const escalation = e.kind === "escalation";
      const watchdog = escalation && e.ref?.startsWith("watchdog:") === true;
      return {
        ...base,
        kind: "action",
        event: watchdog ? "watchdog" : escalation ? "gateFailed" : "needsYou",
        title: e.title,
        body: e.body ?? "",
        actionId: e.actionId,
        // The item itself (§1.18 "a link that opens the item"), where the passkey confirms it.
        link: `${path(project.id, "inbox")}#${encodeURIComponent(e.actionId)}`,
      };
    }
    case "milestone.completed":
      return {
        ...base,
        kind: "alert",
        event: "milestoneDone",
        title: `Milestone ${e.milestoneId} is done`,
        body: "",
        link: path(project.id, "plan"),
      };
    case "budget.warning":
      return {
        ...base,
        kind: "alert",
        event: "budget",
        title:
          e.level === 100
            ? `The ${e.scope === "daily" ? "daily" : "project"} budget is spent: agents are paused`
            : `${String(e.level)} % of the ${e.scope === "daily" ? "daily" : "project"} budget is spent`,
        body: `$${e.spentUsd.toFixed(2)} of $${e.limitUsd.toFixed(2)}.`,
        link: path(project.id, "cost"),
      };
    case "ratelimit.paused":
      return {
        ...base,
        kind: "alert",
        event: "rateLimit",
        title: `${e.agentId} is paused by a rate limit`,
        body: e.resetAt === undefined ? "" : `It goes on at ${e.resetAt} (UTC).`,
        link: path(project.id, "team"),
      };
    default:
      return undefined;
  }
};
