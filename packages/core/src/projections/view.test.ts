import { describe, expect, it } from "vitest";
import type { HqEvent, StoredEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { createEventStore } from "../events/event-store.js";
import { createMemoryStorage } from "../testing/memory-storage.js";
import { createProjectionEngine } from "./engine.js";
import { HQ_PROJECTIONS } from "./index.js";
import { createProjectionView, UI_PROJECTIONS } from "./view.js";

/** ADR 0048: the browser's projection view follows the stream exactly like the daemon's engine. */

const fixture = (type: keyof typeof EVENT_FIXTURES, over: Record<string, unknown> = {}): HqEvent =>
  ({ ...EVENT_FIXTURES[type], ...over }) as HqEvent;

/** A small project's life: hiring, a task through checks and merge, messages delivered, an Inbox item. */
const LOG: HqEvent[] = [
  fixture("project.created"),
  fixture("agent.hired"),
  fixture("agent.state", { status: "idle", reason: undefined }),
  fixture("task.created"),
  fixture("task.assigned"),
  fixture("message.sent"),
  fixture("message.delivered"),
  fixture("task.status", { from: "assigned", to: "in_progress" }),
  fixture("pr.opened"),
  fixture("action.created"),
  fixture("action.resolved"),
  fixture("settings.changed"),
  fixture("project.paused", { reason: "budget" }),
];

/** The daemon side: a real store and engine, returning what it stored. */
const daemonSide = () => {
  const storage = createMemoryStorage();
  const engine = createProjectionEngine({ storage, registrations: HQ_PROJECTIONS });
  engine.rebuild();
  const store = createEventStore({
    storage,
    clock: { now: () => new Date("2026-12-04T10:00:00.000Z") },
    participants: [engine.participant],
  });
  const stored: StoredEvent[] = [];
  store.subscribe((event) => stored.push(event));
  return { engine, store, stored };
};

describe("projection view", () => {
  it("ends in the same state as the engine, whether applied at once or one by one", () => {
    const d = daemonSide();
    d.store.appendMany(LOG, { actor: "hq" });
    const once = createProjectionView(UI_PROJECTIONS, { lastEventId: 0, state: {} });
    expect(once.apply(d.stored)).toHaveProperty("changed");
    const stepwise = createProjectionView(UI_PROJECTIONS, { lastEventId: 0, state: {} });
    for (const event of d.stored) stepwise.apply([event]);
    for (const name of Object.keys(UI_PROJECTIONS) as (keyof typeof UI_PROJECTIONS)[]) {
      expect(once.state(name), name).toEqual(d.engine.state(name));
      expect(stepwise.state(name), name).toEqual(d.engine.state(name));
    }
    expect(once.lastEventId).toBe(d.stored.at(-1)?.id);
    // Delivered messages leave memory, as in the engine (ADR 0008).
    expect(once.state("messages")).toEqual({});
  });

  it("follows the stream the browser gets, with the agent token hashes removed (ADR 0045)", () => {
    const d = daemonSide();
    d.store.appendMany(LOG, { actor: "hq" });
    const redacted = d.stored.map((e) => {
      if (e.type !== "agent.hired" && e.type !== "agent.state") return e;
      const copy: Partial<typeof e> = { ...e };
      delete copy.tokenHash;
      return copy as StoredEvent;
    });
    const view = createProjectionView(UI_PROJECTIONS, { lastEventId: 0, state: {} });
    expect(view.apply(redacted)).toHaveProperty("changed");
    const withoutHash = (rows: object) =>
      Object.fromEntries(
        Object.entries(rows).map(([k, row]) => [k, { ...row, tokenHash: undefined }]),
      );
    expect(withoutHash(view.state("agents"))).toEqual(withoutHash(d.engine.state("agents")));
    expect(view.state("tasks")).toEqual(d.engine.state("tasks"));
  });

  it("continues from a snapshot taken half way", () => {
    const d = daemonSide();
    d.store.appendMany(LOG.slice(0, 6), { actor: "hq" });
    const seed = {
      lastEventId: d.stored.at(-1)?.id ?? 0,
      state: Object.fromEntries(
        Object.keys(UI_PROJECTIONS).map((name) => [
          name,
          d.engine.state(name as keyof typeof UI_PROJECTIONS),
        ]),
      ),
    };
    const view = createProjectionView(UI_PROJECTIONS, seed);
    d.store.appendMany(LOG.slice(6), { actor: "hq" });
    // A replay overlap: events the snapshot already holds are skipped.
    view.apply(d.stored);
    expect(view.state("tasks")).toEqual(d.engine.state("tasks"));
    expect(view.state("pullRequests")).toEqual(d.engine.state("pullRequests"));
  });

  it("reports a gap or an illegal event and keeps its state", () => {
    const d = daemonSide();
    d.store.appendMany(LOG.slice(0, 4), { actor: "hq" });
    const view = createProjectionView(UI_PROJECTIONS, { lastEventId: 0, state: {} });
    const gap = view.apply(d.stored.slice(1));
    expect(gap).toEqual({ diverged: { kind: "gap", expected: 1, got: 2 } });
    expect(view.lastEventId).toBe(0);
    view.apply(d.stored);
    const before = view.all();
    const illegal = view.apply([{ ...d.stored[3], id: 5 } as StoredEvent]);
    expect(illegal).toMatchObject({ diverged: { kind: "illegal", eventId: 5 } });
    expect(view.all()).toBe(before);
    expect(view.lastEventId).toBe(4);
  });

  it("leaves out internal bookkeeping and changes nothing for an event no projection uses", () => {
    expect(Object.keys(UI_PROJECTIONS)).not.toContain("usageOffsets");
    expect(Object.keys(UI_PROJECTIONS)).not.toContain("taskNumbers");
    const view = createProjectionView(UI_PROJECTIONS, { lastEventId: 0, state: {} });
    const before = view.all();
    const result = view.apply([
      { ...(fixture("emergency.stop") as StoredEvent), id: 1, at: "t", actor: "user" },
    ]);
    expect(result).toEqual({ changed: [] });
    expect(view.all()).toBe(before);
    expect(view.lastEventId).toBe(1);
  });
});
