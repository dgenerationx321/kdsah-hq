import { HqError } from "@kdsah-hq/shared";
import { describe, expect, it } from "vitest";
import { agentsProjection, type AgentsState } from "./agents.js";
import { pullRequestsProjection } from "./pull-requests.js";
import { stored } from "./test-helpers.js";

const hired = (): AgentsState => agentsProjection.apply({}, stored("agent.hired"));
const state = (s: AgentsState, overrides: Record<string, unknown>): AgentsState =>
  agentsProjection.apply(
    s,
    stored("agent.state", { reason: undefined, resetAt: undefined, ...overrides }),
  );

describe("agents projection", () => {
  it("hires an agent in provisioning and rejects a duplicate id", () => {
    const s = hired();
    expect(s.meera).toMatchObject({
      status: "provisioning",
      role: "frontend-dev",
      tokenHash: "a".repeat(64),
    });
    expect(() => agentsProjection.apply(s, stored("agent.hired"))).toThrow(/already exists/);
  });

  it("allows any move between live states (hooks can arrive late or not at all)", () => {
    let s = hired();
    for (const status of [
      "idle",
      "working",
      "offline",
      "working",
      "needs_input",
      "stuck",
      "idle",
    ]) {
      s = state(s, { status });
      expect(s.meera?.status).toBe(status);
    }
  });

  it("requires a reason to pause, and keeps reason and reset time only while they apply", () => {
    const s = hired();
    expect(() => state(s, { status: "paused" })).toThrow(/without a reason/);
    const paused = state(s, {
      status: "paused",
      reason: "rate_limit",
      resetAt: "2026-11-30T18:00:00.000Z",
    });
    expect(paused.meera).toMatchObject({
      reason: "rate_limit",
      resetAt: "2026-11-30T18:00:00.000Z",
    });
    const working = state(paused, { status: "working" });
    expect(working.meera).not.toHaveProperty("reason");
    expect(working.meera).not.toHaveProperty("resetAt");
  });

  it("rotates the token hash on restart", () => {
    const s = state(hired(), { status: "working", restarted: true, tokenHash: "c".repeat(64) });
    expect(s.meera?.tokenHash).toBe("c".repeat(64));
  });

  it("treats stopped as final", () => {
    const stopped = state(hired(), { status: "stopped" });
    expect(stopped.meera?.stoppedAt).toBe("2026-11-30T12:00:00.000Z");
    expect(() => state(stopped, { status: "idle" })).toThrow(HqError);
  });

  it("rejects state for an unknown agent", () => {
    expect(() => state({}, { status: "idle" })).toThrow(/does not exist/);
  });
});

describe("pull requests projection", () => {
  it("opens a PR and updates its head on a new push", () => {
    const opened = pullRequestsProjection.apply({}, stored("pr.opened"));
    expect(opened["1"]).toMatchObject({ state: "open", headSha: "b".repeat(40), taskId: "M1-T01" });
    const pushed = pullRequestsProjection.apply(
      opened,
      stored("pr.opened", { headSha: "d".repeat(40) }, "2026-11-30T13:00:00.000Z"),
    );
    expect(pushed["1"]).toMatchObject({
      headSha: "d".repeat(40),
      openedAt: "2026-11-30T12:00:00.000Z",
      updatedAt: "2026-11-30T13:00:00.000Z",
    });
  });

  it("merges an open PR exactly once", () => {
    const merged = pullRequestsProjection.apply(
      pullRequestsProjection.apply({}, stored("pr.opened")),
      stored("pr.merged"),
    );
    expect(merged["1"]).toMatchObject({ state: "merged", mergeSha: "b".repeat(40) });
    expect(() => pullRequestsProjection.apply(merged, stored("pr.merged"))).toThrow(
      /cannot be merged/,
    );
    expect(() => pullRequestsProjection.apply(merged, stored("pr.opened"))).toThrow(
      /cannot be opened again/,
    );
  });

  it("rejects merging an unknown PR", () => {
    expect(() => pullRequestsProjection.apply({}, stored("pr.merged"))).toThrow(/does not exist/);
  });
});
