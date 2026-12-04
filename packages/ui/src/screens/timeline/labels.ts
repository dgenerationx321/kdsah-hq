import type { ClientEvent } from "@kdsah-hq/shared";
import type { MessageKey } from "../../i18n/en.js";

/**
 * Values an event carries as ids (`approve`, `hour`, `security`…) turned into the page's own words
 * (P3-08 part B): each field of each event type maps its values to a message key; a value with no key
 * stays as it is.
 */

type Labels = Readonly<Record<string, MessageKey>>;

const GATE: Labels = {
  checks: "gate.checks",
  qa: "gate.qa",
  security: "gate.security",
  review: "gate.review",
};
const ACCESS_SCOPE: Labels = {
  hour: "inbox.access.hour",
  agent: "inbox.access.agent",
  project: "inbox.access.project",
};
const ACCESS_KIND: Labels = {
  domain: "inbox.access.domain",
  secret: "inbox.access.secret",
  account: "inbox.access.account",
};
const DECISION: Labels = {
  approve: "timeline.word.approve",
  edit: "timeline.word.edit",
  deny: "timeline.word.deny",
  answer: "timeline.word.answer",
};
const RESOLUTION: Labels = {
  approved: "inbox.resolved.approved",
  edited: "inbox.resolved.edited",
  denied: "inbox.resolved.denied",
  answered: "inbox.resolved.answered",
};
const MESSAGE_KIND: Labels = {
  question: "drawer.kind.question",
  handoff: "drawer.kind.handoff",
  blocker: "drawer.kind.blocker",
  decision: "drawer.kind.decision",
  info: "drawer.kind.info",
};
const SIGNIN: Labels = {
  needed: "team.signin.needed",
  started: "team.signin.started",
  failed: "team.signin.failed",
  done: "team.signin.done",
};
const PAUSE: Labels = {
  user: "timeline.word.byYou",
  emergency: "timeline.word.emergency",
  budget: "timeline.word.budget",
};
const EMERGENCY_SCOPE: Labels = {
  project: "emergency.scope.project",
  all: "emergency.scope.all",
};
const BUDGET_SCOPE: Labels = {
  daily: "timeline.word.daily",
  project: "timeline.word.projectBudget",
};
const WATCHDOG: Labels = {
  nudge: "timeline.word.nudge",
  restart: "timeline.word.restart",
  escalate: "timeline.word.escalate",
};
const VIA: Labels = { check_inbox: "timeline.word.inbox", stop_hook: "timeline.word.turnEnd" };
const PEOPLE: Labels = { user: "drawer.from.user", lead: "drawer.from.lead" };

/** Per event type, per field: the labels its values take. */
const BY_TYPE: Readonly<Record<string, Readonly<Record<string, Labels>>>> = {
  "gate.started": { gate: GATE },
  "gate.passed": { gate: GATE },
  "gate.failed": { gate: GATE },
  "gate.reset": { gate: GATE },
  "access.requested": { kind: ACCESS_KIND },
  "access.granted": { kind: ACCESS_KIND, scope: ACCESS_SCOPE },
  "approval.confirmed": { decision: DECISION },
  "action.resolved": { resolution: RESOLUTION },
  "message.sent": { kind: MESSAGE_KIND, fromId: PEOPLE, toId: PEOPLE },
  "message.delivered": { via: VIA },
  "account.signin": { status: SIGNIN },
  "project.paused": { reason: PAUSE },
  "emergency.stop": { scope: EMERGENCY_SCOPE },
  "budget.warning": { scope: BUDGET_SCOPE },
  "watchdog.stuck": { action: WATCHDOG },
};

/** Replaces the id values of `vars` with their words, for this event's type. */
export const labelVars = (
  e: ClientEvent,
  vars: Record<string, string | number>,
  t: (key: MessageKey) => string,
): void => {
  const fields = BY_TYPE[e.type];
  if (fields === undefined) return;
  for (const [field, labels] of Object.entries(fields)) {
    const value = vars[field];
    if (typeof value !== "string") continue;
    const key = labels[value];
    if (key !== undefined) vars[field] = t(key);
  }
};

/** The page's word for an actor (`user`, `hq`, `lead`) when it is not an agent. */
export const actorKey = (actor: string): MessageKey | undefined =>
  actor === "user" ? "drawer.from.user" : actor === "lead" ? "drawer.from.lead" : undefined;
