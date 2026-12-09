import type { AgentRow, AgentStatus } from "@kdsah-hq/shared";
import type { Status } from "../components/StatusGlyph.js";
import type { MessageKey } from "../i18n/en.js";

/** An agent's state (§2.1) as a status shape and as words, shared by Home, Team and the drawer. */

export const AGENT_STATUS: Partial<Record<AgentStatus, Status>> = {
  working: "working",
  needs_input: "needsYou",
  stuck: "failed",
  provisioning: "waiting",
  signing_in: "waiting",
  idle: "waiting",
  paused: "paused",
  offline: "stopped",
};

export const STATUS_LABEL: Record<AgentStatus, MessageKey> = {
  provisioning: "agent.provisioning",
  signing_in: "agent.signing_in",
  idle: "agent.idle",
  working: "agent.working",
  needs_input: "agent.needs_input",
  paused: "agent.paused",
  stuck: "agent.stuck",
  offline: "agent.offline",
  stopped: "agent.stopped",
};

/**
 * Waiting on the lead's answer (ADR 0087) is not waiting for the user: shown as "Waiting for the lead",
 * never as Needs you.
 */
const onLead = (a: Pick<AgentRow, "status" | "reason">): boolean =>
  a.status === "needs_input" && a.reason === "ask_lead";

/** An agent's status shape, reading its reason. */
export const agentStatusShape = (a: Pick<AgentRow, "status" | "reason">): Status | undefined =>
  onLead(a) ? "waiting" : AGENT_STATUS[a.status];

/** An agent's status in words, reading its reason. */
export const agentStatusLabel = (a: Pick<AgentRow, "status" | "reason">): MessageKey =>
  onLead(a) ? "agent.askLead" : STATUS_LABEL[a.status];

/** The status the office draws for an agent (its name tag): waiting on the lead reads as working. */
export const officeStatusOf = (a: Pick<AgentRow, "status" | "reason">): AgentStatus =>
  onLead(a) ? "working" : a.status;
