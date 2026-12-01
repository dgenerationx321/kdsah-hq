import { describe, expect, it } from "vitest";
import { HqError } from "../errors.js";
import { EVENT_FIXTURES } from "../testing/event-fixtures.js";
import { parseEvent } from "./index.js";

const reasonFor = (input: unknown): string => {
  try {
    parseEvent(input);
  } catch (error) {
    expect(error).toBeInstanceOf(HqError);
    return (error as HqError).message;
  }
  throw new Error("expected parseEvent to throw");
};

describe("access events (ADR 0007)", () => {
  const requested = EVENT_FIXTURES["access.requested"];
  const granted = EVENT_FIXTURES["access.granted"];

  it.each([
    ["domain", "api.razorpay.com"],
    ["secret", "STRIPE_KEY"],
    ["account", "github"],
  ])("accepts a %s request for %s", (kind, value) => {
    expect(parseEvent({ ...requested, kind, value }).type).toBe("access.requested");
  });

  it.each([
    ["domain", "https://api.razorpay.com", /value must be a bare lowercase domain/],
    ["domain", "api.razorpay.com/v1", /value must be a bare lowercase domain/],
    ["secret", "sk_live_123", /value must be a secret name like STRIPE_KEY/],
    ["account", "bitbucket", /value must be one of anthropic, openai, github, gitlab, telegram/],
  ])("refuses a %s request for %s", (kind, value, pattern) => {
    expect(reasonFor({ ...requested, kind, value })).toMatch(pattern);
  });

  it("requires an expiry for a one-hour grant", () => {
    const withoutExpiry = { ...granted, expiresAt: undefined };
    expect(reasonFor(withoutExpiry)).toMatch(/expiresAt is required for a one-hour grant/);
  });

  it("requires an agent for agent and hour scopes, and none for project scope", () => {
    const withoutAgent = { ...granted, agentId: undefined };
    expect(reasonFor({ ...withoutAgent, scope: "agent", expiresAt: undefined })).toMatch(
      /agentId is required for scope agent/,
    );
    expect(reasonFor({ ...granted, scope: "project", expiresAt: undefined })).toMatch(
      /agentId must be absent for a project-wide grant/,
    );
    expect(parseEvent({ ...withoutAgent, scope: "project", expiresAt: undefined }).type).toBe(
      "access.granted",
    );
  });

  it("lets only one-hour grants expire", () => {
    expect(reasonFor({ ...granted, scope: "agent" })).toMatch(
      /expiresAt must be absent for scope agent: only one-hour grants expire/,
    );
  });

  it("never carries a secret value: only a name fits", () => {
    expect(reasonFor({ ...granted, kind: "secret", value: "hunter2-value" })).toMatch(
      /secret name/,
    );
  });
});
