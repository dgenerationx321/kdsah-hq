import type { AgentStatus } from "@kdsah-hq/shared";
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
