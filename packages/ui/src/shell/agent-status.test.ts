import { describe, expect, it } from "vitest";
import { agentStatusLabel, agentStatusShape, officeStatusOf } from "./agent-status.js";

/** ADR 0087: waiting on the lead is never shown as waiting for the user. */
describe("agent status words and shapes", () => {
  it("waiting on the lead reads as such, not as Needs you", () => {
    const a = { status: "needs_input" as const, reason: "ask_lead" as const };
    expect(agentStatusShape(a)).toBe("waiting");
    expect(agentStatusLabel(a)).toBe("agent.askLead");
    expect(officeStatusOf(a)).toBe("working");
  });

  it("a question to the user still reads as Needs you", () => {
    const a = { status: "needs_input" as const, reason: "ask_user" as const };
    expect(agentStatusShape(a)).toBe("needsYou");
    expect(agentStatusLabel(a)).toBe("agent.needs_input");
    expect(officeStatusOf(a)).toBe("needs_input");
  });
});
