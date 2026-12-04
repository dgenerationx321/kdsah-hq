import { describe, expect, it } from "vitest";
import type { ClientEvent, EventsPage } from "@kdsah-hq/shared";
import { eventsUpTo, momentOf, rebuild, type PageReader } from "./replay.js";

/** Replay: the project rebuilt to a chosen event, in the browser (ADR 0054). */

const at = "2026-12-05T10:00:00.000Z";
const log: ClientEvent[] = [
  {
    type: "plan.created",
    milestones: [{ milestoneId: "M1", title: "Skeleton", position: 0, acceptance: ["Boots"] }],
  },
  {
    type: "task.created",
    taskId: "M1-T01",
    milestoneId: "M1",
    title: "App shell with routing",
    body: "The shell with routing for every page we plan.",
    role: "frontend-dev",
    files: ["src/**"],
    needs: [],
    size: "S",
    acceptance: ["Works"],
    shared: [],
  },
  {
    type: "agent.hired",
    agentId: "meera",
    name: "Meera",
    role: "frontend-dev",
    cli: "claude-code",
    sandboxMode: "lite",
  },
  { type: "task.assigned", taskId: "M1-T01", agentId: "meera", branch: "meera/M1-T01" },
].map((e, i) => ({ id: i + 1, at, actor: "hq", ...e }) as unknown as ClientEvent);

/** The daemon's paging over `log`: newest first, `limit` per page. */
const reader =
  (calls: (number | undefined)[]): PageReader =>
  (before, limit) => {
    calls.push(before);
    const older = log
      .filter((e) => before === undefined || e.id < before)
      .sort((a, b) => b.id - a.id);
    const events = older.slice(0, limit);
    const last = events.at(-1);
    const page: EventsPage = {
      events,
      nextBefore: last !== undefined && older.length > limit ? last.id : null,
    };
    return Promise.resolve(page);
  };

describe("replay", () => {
  it("reads every event up to the chosen one, oldest first", async () => {
    const calls: (number | undefined)[] = [];
    const events = await eventsUpTo(reader(calls), 3);
    expect(events.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(calls).toEqual([4]);
  });

  it("rebuilds the projections to that moment", async () => {
    const before = momentOf(rebuild(await eventsUpTo(reader([]), 3)));
    expect(before).toMatchObject({
      tasks: { todo: 1 },
      agents: 1,
      milestones: { done: 0, total: 1 },
    });
    const after = momentOf(rebuild(await eventsUpTo(reader([]), 4)));
    expect(after.tasks).toEqual({ assigned: 1 });
  });
});
