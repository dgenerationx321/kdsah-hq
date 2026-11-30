import {
  parseEvent,
  toEventRow,
  type EventStorage,
  type HqEventType,
  type NewEventRow,
} from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { afterEach, describe, expect, it } from "vitest";

export interface StorageUnderTest {
  storage: EventStorage;
  close?: () => void;
}

const AT = "2026-11-30T12:00:00.000Z";

export const rowFor = (type: HqEventType, overrides: Record<string, unknown> = {}): NewEventRow =>
  toEventRow(parseEvent({ ...EVENT_FIXTURES[type], ...overrides }), { at: AT, actor: "hq" });

/**
 * One behaviour suite every `EventStorage` must pass (in-memory in core, SQLite in daemon), so the
 * fake used by core tests cannot drift from the real adapter.
 */
export const describeEventStorageContract = (name: string, open: () => StorageUnderTest): void => {
  describe(`EventStorage contract: ${name}`, () => {
    let current: StorageUnderTest | undefined;
    const storage = (): EventStorage => {
      current = open();
      return current.storage;
    };

    afterEach(() => {
      current?.close?.();
      current = undefined;
    });

    it("inserts rows with increasing ids and reads them back unchanged", () => {
      const s = storage();
      const input = [rowFor("project.resumed"), rowFor("task.created"), rowFor("task.assigned")];
      const inserted = s.insertEvents(input);
      expect(inserted.map((r) => r.id)).toEqual(
        [...inserted.map((r) => r.id)].sort((a, b) => a - b),
      );
      expect(new Set(inserted.map((r) => r.id)).size).toBe(3);
      expect(s.readSince(0, {}, 100)).toEqual(inserted);
      expect(inserted.map((row) => ({ ...row, id: undefined }))).toEqual(
        input.map((row) => ({ ...row, id: undefined })),
      );
    });

    it("returns only rows after the given id", () => {
      const s = storage();
      const [first, second] = s.insertEvents([rowFor("project.resumed"), rowFor("project.paused")]);
      if (first === undefined || second === undefined) throw new Error("insert failed");
      expect(s.readSince(first.id, {}, 100)).toEqual([second]);
    });

    it("filters by type, by task and by both", () => {
      const s = storage();
      s.insertEvents([
        rowFor("task.created"),
        rowFor("task.status", { taskId: "M1-T02" }),
        rowFor("task.status"),
        rowFor("project.resumed"),
      ]);
      expect(s.readSince(0, { types: ["task.status"] }, 100)).toHaveLength(2);
      expect(s.readSince(0, { taskId: "M1-T01" }, 100)).toHaveLength(2);
      const both = s.readSince(0, { types: ["task.status"], taskId: "M1-T02" }, 100);
      expect(both.map((r) => [r.type, r.taskId])).toEqual([["task.status", "M1-T02"]]);
      expect(s.readSince(0, { types: [] }, 100)).toEqual([]);
    });

    it("respects the limit", () => {
      const s = storage();
      s.insertEvents(Array.from({ length: 7 }, () => rowFor("project.resumed")));
      const page = s.readSince(0, {}, 3);
      expect(page).toHaveLength(3);
      const last = page.at(-1);
      if (last === undefined) throw new Error("empty page");
      expect(s.readSince(last.id, {}, 100)).toHaveLength(4);
    });

    it("rolls back everything when a transaction throws", () => {
      const s = storage();
      expect(() =>
        s.transaction(() => {
          s.insertEvents([rowFor("project.resumed")]);
          s.putSnapshot({ projection: "tasks", lastEventId: 1, version: 1, state: "{}", at: AT });
          throw new Error("boom");
        }),
      ).toThrow("boom");
      expect(s.readSince(0, {}, 100)).toEqual([]);
      expect(s.getSnapshot("tasks")).toBeUndefined();
    });

    it("rolls back only the inner part of a nested transaction", () => {
      const s = storage();
      s.transaction(() => {
        s.insertEvents([rowFor("project.paused")]);
        try {
          s.transaction(() => {
            s.insertEvents([rowFor("project.resumed")]);
            throw new Error("inner");
          });
        } catch {
          // expected
        }
      });
      expect(s.readSince(0, {}, 100).map((r) => r.type)).toEqual(["project.paused"]);
    });

    it("stores, overwrites and reads snapshots", () => {
      const s = storage();
      expect(s.getSnapshot("tasks")).toBeUndefined();
      s.putSnapshot({ projection: "tasks", lastEventId: 5, version: 1, state: '{"a":1}', at: AT });
      s.putSnapshot({ projection: "tasks", lastEventId: 9, version: 2, state: '{"a":2}', at: AT });
      expect(s.getSnapshot("tasks")).toEqual({
        projection: "tasks",
        lastEventId: 9,
        version: 2,
        state: '{"a":2}',
        at: AT,
      });
    });
  });
};
