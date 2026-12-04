import { describe, expect, it } from "vitest";
import type { ClientEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { en } from "../../i18n/en.js";
import { hi } from "../../i18n/hi.js";
import { AUDIT_TYPES, describeEvent, kindOf, matches, mergeEvents } from "./model.js";

/** The Timeline's plain words, kinds and filters (P3-08 part B). */

const KEYS = new Set(Object.keys(en));
const fill = (text: string, vars: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/gu, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]),
  );

const asEvent = (fixture: object, id = 1): ClientEvent =>
  ({ id, at: "2026-12-05T10:00:00.000Z", actor: "hq", ...fixture }) as unknown as ClientEvent;

describe("describeEvent", () => {
  it("has plain words for every event type, every value filled, in English and Hindi", () => {
    for (const [type, fixture] of Object.entries(EVENT_FIXTURES)) {
      const { key, vars } = describeEvent(asEvent(fixture), KEYS);
      expect(key, type).toBe(`ev.${type}`);
      expect(fill(en[key], vars), `${type} (en)`).not.toMatch(/\{\w+\}/u);
      expect(fill(hi[key], vars), `${type} (hi)`).not.toMatch(/\{\w+\}/u);
    }
  });

  it("reads a type it has no words for as its name", () => {
    expect(describeEvent(asEvent({ type: "future.thing" }), KEYS)).toEqual({
      key: "ev.unknown",
      vars: { type: "future.thing" },
    });
  });
});

describe("kinds and filters", () => {
  it("groups types", () => {
    expect(kindOf("task.status")).toBe("tasks");
    expect(kindOf("gate.failed")).toBe("prs");
    expect(kindOf("approval.confirmed")).toBe("approvals");
    expect(kindOf("access.granted")).toBe("access");
    expect(kindOf("usage.recorded")).toBe("cost");
    expect(kindOf("emergency.stop")).toBe("system");
    expect(AUDIT_TYPES.has("pr.merged")).toBe(true);
  });

  it("filters by kind, agent (or actor), task and the audit", () => {
    const status = asEvent({ type: "task.status", taskId: "M1-T01", from: "todo", to: "assigned" });
    const hired = asEvent({ type: "agent.hired", agentId: "meera" });
    const merged = asEvent({ type: "pr.merged", prNumber: 3, taskId: "M1-T01" });
    const none = { kinds: [], audit: false } as const;
    expect(matches(status, { ...none, kinds: ["tasks"] })).toBe(true);
    expect(matches(hired, { ...none, kinds: ["tasks"] })).toBe(false);
    expect(matches(hired, { ...none, agent: "meera" })).toBe(true);
    expect(matches(status, { ...none, task: "M1-T01" })).toBe(true);
    expect(matches(status, { ...none, audit: true })).toBe(false);
    expect(matches(merged, { ...none, audit: true })).toBe(true);
  });

  it("merges live events with pages newest first, once each", () => {
    const e = (id: number) => asEvent({ type: "task.created" }, id);
    expect(mergeEvents([e(9), e(8)], [e(8), e(7)]).map((x) => x.id)).toEqual([9, 8, 7]);
  });
});
