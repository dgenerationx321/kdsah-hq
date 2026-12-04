import { describe, expect, it } from "vitest";
import { projectStatusProjection } from "./project-status.js";
import { stored } from "./test-helpers.js";

/** ADR 0049: the project's status and why it is paused, from the event stream. */
describe("projectStatus projection", () => {
  const apply = projectStatusProjection.apply.bind(projectStatusProjection);

  it("records a pause with its reason, then the resume", () => {
    const paused = apply(
      {},
      stored("project.paused", { reason: "budget" }, "2026-12-04T10:00:00.000Z"),
    );
    expect(paused).toEqual({
      current: { status: "paused", reason: "budget", since: "2026-12-04T10:00:00.000Z" },
    });
    const resumed = apply(paused, stored("project.resumed", {}, "2026-12-04T11:00:00.000Z"));
    expect(resumed).toEqual({ current: { status: "active", since: "2026-12-04T11:00:00.000Z" } });
  });

  it("ignores every other event", () => {
    const state = {};
    expect(apply(state, stored("project.created"))).toBe(state);
  });
});
