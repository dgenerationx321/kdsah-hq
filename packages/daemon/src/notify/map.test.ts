import { describe, expect, it } from "vitest";
import { parseEvent, type StoredEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";
import { notificationFor, SENT_TYPES, type NotifyProject } from "./map.js";

/** Which events reach Telegram (§1.18 "Sent"; ADR 0063). */

const PROJECT: NotifyProject = { id: "shop-7f3a2c", name: "Shop", status: "active" };

const ev = (
  type: keyof typeof EVENT_FIXTURES,
  over: Record<string, unknown> = {},
): StoredEvent => ({
  ...parseEvent({ ...EVENT_FIXTURES[type], ...over }),
  id: 1,
  at: "2026-12-05T10:00:00.000Z",
  actor: "hq",
});

describe("notificationFor", () => {
  it("an Inbox item is Needs you, linked to that item in the Inbox", () => {
    const n = notificationFor(
      ev("action.created", { kind: "merge", title: "Merge PR #7" }),
      PROJECT,
    );
    expect(n).toMatchObject({
      kind: "action",
      event: "needsYou",
      title: "Merge PR #7",
      link: "/p/shop-7f3a2c/inbox#act_merge1",
      projectName: "Shop",
      projectStatus: "active",
    });
  });

  it("escalations are their own kinds: a gate that keeps failing, or the watchdog", () => {
    const gate = ev("action.created", { kind: "escalation", ref: "gate:M1-T01:qa" });
    expect(notificationFor(gate, PROJECT)?.event).toBe("gateFailed");
    const stuck = ev("action.created", { kind: "escalation", ref: "watchdog:meera:M1-T01" });
    expect(notificationFor(stuck, PROJECT)?.event).toBe("watchdog");
  });

  it("milestone done, budget warnings and rate-limit pauses, each with its screen", () => {
    expect(notificationFor(ev("milestone.completed"), PROJECT)).toMatchObject({
      event: "milestoneDone",
      link: "/p/shop-7f3a2c/plan",
    });
    const budget = notificationFor(
      ev("budget.warning", { scope: "daily", level: 80, spentUsd: 8, limitUsd: 10 }),
      PROJECT,
    );
    expect(budget).toMatchObject({ event: "budget", link: "/p/shop-7f3a2c/cost" });
    expect(budget?.title).toBe("80 % of the daily budget is spent");
    expect(notificationFor(ev("ratelimit.paused"), PROJECT)).toMatchObject({
      event: "rateLimit",
      link: "/p/shop-7f3a2c/team",
    });
  });

  it("nothing else, and not a budget item twice (the warning carries it)", () => {
    expect(notificationFor(ev("action.created", { kind: "budget" }), PROJECT)).toBeUndefined();
    expect(notificationFor(ev("task.created"), PROJECT)).toBeUndefined();
    expect(notificationFor(ev("usage.recorded"), PROJECT)).toBeUndefined();
  });

  it("Autopilot merge (ADR 0086): no ping for an item it takes, one for its merge and for a hold", () => {
    const auto: NotifyProject = { ...PROJECT, autoMerge: true };
    expect(notificationFor(ev("action.created", { kind: "merge" }), auto)).toBeUndefined();
    // A revert is still the user's to merge: announced as before.
    expect(
      notificationFor(
        ev("action.created", { kind: "merge", ref: `revert:M1-T01:${"a".repeat(40)}` }),
        auto,
      ),
    ).toMatchObject({ event: "needsYou" });
    expect(notificationFor(ev("pr.merged", { by: "auto", prNumber: 7 }), auto)).toMatchObject({
      kind: "alert",
      event: "autoMerged",
      title: "Autopilot merged PR #7",
      link: "/p/shop-7f3a2c/timeline",
    });
    expect(notificationFor(ev("pr.merged", { by: "user" }), auto)).toBeUndefined();
    const hold =
      "Autopilot left PR #7 (at aaaaaaa) for you to merge: it changes secrets or keys (.env). It is in your Inbox.";
    expect(
      notificationFor(
        ev("message.sent", { fromId: "hq", toId: "user", kind: "info", body: hold }),
        auto,
      ),
    ).toMatchObject({ event: "autoMerged", body: hold, link: "/p/shop-7f3a2c/inbox" });
    expect(
      notificationFor(
        ev("message.sent", { fromId: "hq", toId: "user", kind: "info", body: "Something else" }),
        auto,
      ),
    ).toBeUndefined();
  });

  it("only the types in SENT_TYPES can become a notification (the daemon checks it first)", () => {
    for (const type of Object.keys(EVENT_FIXTURES) as (keyof typeof EVENT_FIXTURES)[]) {
      if (!SENT_TYPES.has(type)) expect(notificationFor(ev(type), PROJECT), type).toBeUndefined();
    }
  });
});
