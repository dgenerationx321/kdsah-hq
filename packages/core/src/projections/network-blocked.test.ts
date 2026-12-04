import { describe, expect, it } from "vitest";
import { parseEvent, type NetworkBlockedState, type StoredEvent } from "@kdsah-hq/shared";
import { NETWORK_BLOCKED_KEEP, networkBlockedProjection } from "./network-blocked.js";

/** The blocked-requests log (§1.7 Visibility, ADR 0057). */

const blocked = (id: number, host = `h${String(id)}.example.com`): StoredEvent => ({
  ...parseEvent({ type: "network.blocked", agentId: "kabir", host, port: 443, via: "proxy" }),
  id,
  at: "2026-12-05T10:00:00.000Z",
  actor: "hq",
});

const after = (events: StoredEvent[]): NetworkBlockedState =>
  events.reduce<NetworkBlockedState>((s, e) => networkBlockedProjection.apply(s, e), {});

describe("networkBlocked", () => {
  it("keeps each blocked request by its event id", () => {
    expect(after([blocked(7, "pastebin.com")])).toEqual({
      "7": {
        id: 7,
        agentId: "kabir",
        host: "pastebin.com",
        port: 443,
        via: "proxy",
        at: "2026-12-05T10:00:00.000Z",
      },
    });
  });

  it("keeps only the newest ones", () => {
    const events = Array.from({ length: NETWORK_BLOCKED_KEEP + 5 }, (_, i) => blocked(i + 1));
    const state = after(events);
    const ids = Object.keys(state).map(Number);
    expect(ids).toHaveLength(NETWORK_BLOCKED_KEEP);
    expect(Math.min(...ids)).toBe(6);
    expect(Math.max(...ids)).toBe(NETWORK_BLOCKED_KEEP + 5);
  });
});
