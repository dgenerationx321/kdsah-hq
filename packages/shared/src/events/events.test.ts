import { describe, expect, it } from "vitest";
import { HqError } from "../errors.js";
import { EVENT_FIXTURES } from "../testing/event-fixtures.js";
import {
  EVENT_TYPES,
  fromEventRow,
  HqEventSchema,
  parseEvent,
  toEventRow,
  type EventRow,
  type HqEvent,
} from "./index.js";

/** §1.5 "Event types (v1)", copied literally, plus the ADR 0002 events. */
const SPEC_EVENT_TYPES = [
  "project.created",
  "prd.ingested",
  "spec.approved",
  "plan.created",
  "team.proposed",
  "team.approved",
  "agent.hired",
  "agent.state",
  "task.created",
  "task.assigned",
  "task.status",
  "message.sent",
  "message.delivered",
  "tool.used",
  "handoff.written",
  "pr.opened",
  "gate.started",
  "gate.passed",
  "gate.failed",
  "pr.merged",
  "task.reverted",
  "action.created",
  "action.resolved",
  "usage.recorded",
  "budget.warning",
  "ratelimit.paused",
  "ratelimit.resumed",
  "watchdog.stuck",
  "emergency.stop",
  "milestone.completed",
];
const ADR_0002_EVENT_TYPES = ["project.paused", "project.resumed"];
const ADR_0007_EVENT_TYPES = [
  "access.requested",
  "access.granted",
  "access.revoked",
  "network.blocked",
  "credential.issued",
  "account.signin",
];
/** Stack domains decided at setup (OQ-20, ADR 0065). */
const ADR_0065_EVENT_TYPES = ["stack.domains.decided"];

/** The lead's draft plan (ADR 0025). */
const ADR_0025_EVENT_TYPES = [
  "plan.milestone.drafted",
  "plan.milestone.removed",
  "plan.task.drafted",
  "plan.task.revised",
  "plan.task.removed",
  // ADR 0027
  "tasks.prioritized",
  // ADR 0036
  "plan.change.drafted",
  "plan.cancel.drafted",
  "plan.change.discarded",
  "task.revised",
  // ADR 0039
  "spec.submitted",
  // ADR 0040
  "milestone.ready",
  "milestone.review.submitted",
  // ADR 0041
  "gate.reset",
  "gate.cancelled",
  // ADR 0043
  "settings.changed",
  // ADR 0045
  "approval.confirmed",
];

const meta = { at: "2026-11-30T12:00:00.000Z", actor: "hq" as const };

describe("event catalogue", () => {
  it("has exactly the §1.5 event types plus the ADR 0002, 0007 and 0025 ones", () => {
    expect([...EVENT_TYPES].sort()).toEqual(
      [
        ...SPEC_EVENT_TYPES,
        ...ADR_0002_EVENT_TYPES,
        ...ADR_0007_EVENT_TYPES,
        ...ADR_0065_EVENT_TYPES,
        ...ADR_0025_EVENT_TYPES,
      ].sort(),
    );
  });

  it("has a fixture for every event type", () => {
    expect(Object.keys(EVENT_FIXTURES).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it("never uses a payload field that collides with stored metadata or carries a token", () => {
    for (const member of HqEventSchema.options) {
      const fields = Object.keys(member.shape);
      expect(fields, member.shape.type.value).not.toContain("id");
      expect(fields, member.shape.type.value).not.toContain("at");
      expect(fields, member.shape.type.value).not.toContain("actor");
      expect(fields, member.shape.type.value).not.toContain("token");
    }
  });
});

describe.each(Object.entries(EVENT_FIXTURES))("%s", (type, fixture) => {
  it("parses its fixture", () => {
    expect(parseEvent(fixture).type).toBe(type);
  });

  it("round-trips through an events row", () => {
    const row = toEventRow(parseEvent(fixture), meta);
    const stored = fromEventRow({ ...row, id: 7 });
    expect(stored).toEqual({ ...parseEvent(fixture), id: 7, ...meta });
  });

  it("rejects an unknown extra field", () => {
    expect(() => parseEvent({ ...fixture, surprise: 1 })).toThrow(/unknown field surprise/);
  });
});

describe("events rows", () => {
  it("lifts agentId and taskId into their own columns", () => {
    const row = toEventRow(parseEvent(EVENT_FIXTURES["task.assigned"]), meta);
    expect(row.agentId).toBe("meera");
    expect(row.taskId).toBe("M1-T01");
    expect(JSON.parse(row.payload)).not.toHaveProperty("type");
  });

  it("leaves the columns null when the event has no agent or task", () => {
    const row = toEventRow(parseEvent(EVENT_FIXTURES["emergency.stop"]), meta);
    expect(row.agentId).toBeNull();
    expect(row.taskId).toBeNull();
  });

  it("rejects a stored row whose payload is not JSON", () => {
    const row: EventRow = {
      id: 3,
      ...meta,
      agentId: null,
      taskId: null,
      type: "project.resumed",
      payload: "{oops",
    };
    expect(() => fromEventRow(row)).toThrow(HqError);
  });

  it("rejects an unknown actor", () => {
    const event = parseEvent(EVENT_FIXTURES["project.resumed"]);
    expect(() => toEventRow(event, { at: meta.at, actor: "Bad Actor" as "hq" })).toThrow(
      /Event actor is not valid/,
    );
  });
});

describe("event validation messages", () => {
  const expectEventError = (input: unknown, pattern: RegExp): void => {
    try {
      parseEvent(input);
    } catch (error) {
      expect(error).toBeInstanceOf(HqError);
      expect((error as HqError).code).toBe("EVENT_INVALID");
      expect((error as HqError).message).toMatch(pattern);
      return;
    }
    throw new Error("expected parseEvent to throw");
  };

  it("names the allowed types for an unknown event type", () => {
    expectEventError({ type: "task.exploded" }, /type must be one of .*task\.created/);
  });

  it("explains a bad task id", () => {
    expectEventError(
      { ...EVENT_FIXTURES["task.status"], taskId: "task-7" },
      /taskId must look like M2-T07/,
    );
  });

  it("refuses a token field even if someone adds one", () => {
    expectEventError({ ...EVENT_FIXTURES["agent.hired"], token: "secret" }, /unknown field token/);
  });

  it("refuses a branch that does not follow the naming rule", () => {
    expectEventError(
      { ...EVENT_FIXTURES["task.assigned"], branch: "main" },
      /branch must look like meera\/M2-T07-cart-page/,
    );
  });

  it("types are narrowed by the discriminator", () => {
    const event: HqEvent = parseEvent(EVENT_FIXTURES["gate.failed"]);
    if (event.type !== "gate.failed") throw new Error("narrowing failed");
    expect(event.report.findings[0]?.severity).toBe("high");
  });
});
