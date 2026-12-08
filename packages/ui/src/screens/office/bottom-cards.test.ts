import { describe, expect, it } from "vitest";
import type { ActionRow, ClientEvent, TaskRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";
import { activeTasks, newestQuestion, recentOf } from "./BottomCards.js";

const action = (id: string, kind: string, status: string, createdAt: string) =>
  ({ id, kind, status, createdAt, title: id }) as unknown as ActionRow;
const task = (id: string, status: string) => ({ id, status, title: id }) as unknown as TaskRow;

describe("the cards under the office (R6)", () => {
  it("picks the newest open question", () => {
    const state = {
      actions: {
        a: action("a", "question", "open", "2026-12-08T10:00:00.000Z"),
        b: action("b", "question", "open", "2026-12-08T11:00:00.000Z"),
        c: action("c", "merge", "open", "2026-12-08T12:00:00.000Z"),
        d: action("d", "question", "resolved", "2026-12-08T13:00:00.000Z"),
      },
    } as unknown as ProjectState;
    expect(newestQuestion(state)?.id).toBe("b");
    expect(newestQuestion({ actions: {} } as unknown as ProjectState)).toBeUndefined();
  });

  it("lists the work under way, furthest along first", () => {
    const state = {
      tasks: {
        a: task("M1-T03", "assigned"),
        b: task("M1-T01", "ready_to_merge"),
        c: task("M1-T02", "in_progress"),
        d: task("M1-T04", "done"),
        e: task("M1-T05", "todo"),
      },
    } as unknown as ProjectState;
    expect(activeTasks(state).map((t) => t.id)).toEqual(["M1-T02", "M1-T01", "M1-T03"]);
  });

  it("shows the last events worth reading, never the chatter", () => {
    const ev = (id: number, type: string) => ({ id, type }) as unknown as ClientEvent;
    const events = [
      ev(9, "tool.used"),
      ev(8, "pr.merged"),
      ev(7, "usage.recorded"),
      ev(6, "task.status"),
    ];
    expect(recentOf(events).map((e) => e.id)).toEqual([8, 6]);
    expect(recentOf(Array.from({ length: 9 }, (_, i) => ev(i, "task.status")))).toHaveLength(5);
  });
});
