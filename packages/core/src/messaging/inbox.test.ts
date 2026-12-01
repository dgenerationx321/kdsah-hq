import { describe, expect, it } from "vitest";
import type { AgentId, MessageRow, MessagesState } from "@kdsah-hq/shared";
import { deliveryEvents, formatForAgent, inboxFor } from "./inbox.js";

let nextSeq = 1;
const msg = (
  id: string,
  threadId: string,
  toId: string,
  at: string,
  delivered = false,
): MessageRow => ({
  seq: Date.parse(at) + nextSeq++ / 1000,
  id,
  threadId,
  fromId: "ravi",
  toId,
  kind: "question",
  body: `body ${id}`,
  at,
  ...(delivered ? { deliveredAt: at } : {}),
});

const state = (...rows: MessageRow[]): MessagesState =>
  Object.fromEntries(rows.map((r) => [r.id, r]));
const meera = "meera" as AgentId;

describe("inboxFor", () => {
  it("returns only undelivered messages for the agent, newest thread first, oldest first inside", () => {
    const s = state(
      msg("m1", "t1", "meera", "2026-12-01T10:00:00.000Z"),
      msg("m2", "t2", "meera", "2026-12-01T10:05:00.000Z"),
      msg("m3", "t1", "meera", "2026-12-01T10:02:00.000Z"),
      msg("m4", "t3", "ravi", "2026-12-01T10:06:00.000Z"),
      msg("m5", "t2", "meera", "2026-12-01T10:01:00.000Z", true),
    );
    expect(inboxFor(s, meera, false, 20).map((m) => m.id)).toEqual(["m2", "m1", "m3"]);
  });

  it("gives lead messages only to the lead", () => {
    const s = state(msg("m1", "t1", "lead", "2026-12-01T10:00:00.000Z"));
    expect(inboxFor(s, meera, false, 20)).toEqual([]);
    expect(inboxFor(s, meera, true, 20).map((m) => m.id)).toEqual(["m1"]);
  });

  it("caps the number of messages", () => {
    const s = state(
      msg("m1", "t1", "meera", "2026-12-01T10:00:00.000Z"),
      msg("m2", "t1", "meera", "2026-12-01T10:01:00.000Z"),
    );
    expect(inboxFor(s, meera, false, 1).map((m) => m.id)).toEqual(["m1"]);
  });
});

it("keeps sending order for messages sent in the same millisecond", () => {
  const at = "2026-12-01T10:00:00.000Z";
  const first: MessageRow = { ...msg("zz_late_id", "t1", "meera", at), seq: 1 };
  const second: MessageRow = { ...msg("aa_early_id", "t1", "meera", at), seq: 2 };
  expect(inboxFor(state(second, first), meera, false, 20).map((m) => m.id)).toEqual([
    "zz_late_id",
    "aa_early_id",
  ]);
});

describe("delivery", () => {
  it("builds one delivered event per message and a readable block", () => {
    const rows = [msg("m1", "t1", "meera", "2026-12-01T10:00:00.000Z")];
    expect(deliveryEvents(rows, meera, "stop_hook")).toEqual([
      { type: "message.delivered", messageId: "m1", agentId: "meera", via: "stop_hook" },
    ]);
    expect(formatForAgent(rows)).toContain("[question] from ravi (thread t1):\nbody m1");
  });
});
