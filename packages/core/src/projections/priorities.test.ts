import { describe, expect, it } from "vitest";
import { parseEvent, type PrioritiesState, type StoredEvent } from "@kdsah-hq/shared";
import { prioritiesProjection } from "./priorities.js";

/** The lead's order for ready tasks (ADR 0027). */

let id = 0;
const prioritized = (taskIds: string[]): StoredEvent => {
  id += 1;
  return {
    ...parseEvent({ type: "tasks.prioritized", taskIds }),
    id,
    at: "2026-12-03T10:00:00.000Z",
    actor: "hq",
  };
};

const after = (events: StoredEvent[]) =>
  events.reduce<PrioritiesState>((s, e) => prioritiesProjection.apply(s, e), {});

describe("priorities projection", () => {
  it("ranks the listed tasks in order", () => {
    expect(after([prioritized(["M1-T03", "M1-T01"])])).toEqual({
      "M1-T03": { id: "M1-T03", rank: 0 },
      "M1-T01": { id: "M1-T01", rank: 1 },
    });
  });

  it("each event replaces the whole order: unlisted tasks lose their rank", () => {
    const state = after([prioritized(["M1-T03", "M1-T01"]), prioritized(["M1-T02"])]);
    expect(state).toEqual({ "M1-T02": { id: "M1-T02", rank: 0 } });
  });

  it("refuses a list naming a task twice", () => {
    expect(() => parseEvent({ type: "tasks.prioritized", taskIds: ["M1-T01", "M1-T01"] })).toThrow(
      /more than once/u,
    );
  });
});
