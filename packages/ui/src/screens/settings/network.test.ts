import { describe, expect, it } from "vitest";
import { UI_PROJECTIONS } from "@kdsah-hq/core";
import type { AllowlistView, NetworkBlockedRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";
import { activeGrants, allows, blockedLog, blockedState, requestHistory } from "./network.js";

/** Settings → Network's pure reads (P3-09 part C, ADR 0057). */

const empty = (): ProjectState =>
  Object.fromEntries(
    Object.entries(UI_PROJECTIONS).map(([name, r]) => [name, r.initial]),
  ) as ProjectState;

const row = (id: number, host: string, agentId = "kabir"): NetworkBlockedRow =>
  ({ id, agentId, host, via: "proxy", at: "2026-12-05T10:00:00Z" }) as NetworkBlockedRow;

const list = (domains: string[], open = false): AllowlistView => ({
  open,
  entries: domains.map((domain) => ({ domain, layer: "project", exfilRisk: false })),
});

const state = (): ProjectState => ({
  ...empty(),
  agents: {
    kabir: { id: "kabir", name: "Kabir", status: "working" },
    old: { id: "old", name: "Old", status: "stopped" },
  } as unknown as ProjectState["agents"],
  accessRequests: {
    r1: {
      id: "r1",
      actionId: "act_1",
      agentId: "kabir",
      kind: "domain",
      value: "pypi.org",
      reason: "packages",
      status: "pending",
      requestedAt: "2026-12-05T09:00:00Z",
    },
    r2: {
      id: "r2",
      actionId: "act_2",
      agentId: "kabir",
      kind: "domain",
      value: "docs.rs",
      reason: "docs",
      status: "denied",
      requestedAt: "2026-12-05T09:30:00Z",
    },
  } as unknown as ProjectState["accessRequests"],
  networkBlocked: { "3": row(3, "a.example.com"), "9": row(9, "b.example.com") },
});

describe("network reads", () => {
  it("a domain covers its subdomains; an open list allows everything", () => {
    expect(allows(list(["example.com"]), "api.example.com")).toBe(true);
    expect(allows(list(["example.com"]), "badexample.com")).toBe(false);
    expect(allows(list([], true), "anything.org")).toBe(true);
    expect(allows(undefined, "example.com")).toBe(false);
  });

  it("says what can be done about each blocked host", () => {
    const s = state();
    const lists = { kabir: list(["allowed.example.com"]) };
    for (const host of ["10.0.0.8", "::ffff:10.0.0.8", "localhost", "cafe"]) {
      expect(blockedState(row(1, host), s, lists), host).toEqual({ kind: "notDomain" });
    }
    expect(blockedState(row(1, "x.example.com", "old"), s, lists)).toEqual({ kind: "gone" });
    // Nothing is offered until the lists are read.
    expect(blockedState(row(1, "x.example.com"), s, undefined)).toEqual({ kind: "reading" });
    expect(blockedState(row(1, "allowed.example.com."), s, lists)).toEqual({ kind: "allowed" });
    expect(blockedState(row(1, "PyPI.org."), s, lists)).toEqual({
      kind: "waiting",
      actionId: "act_1",
    });
    // A denied request may be asked again.
    expect(blockedState(row(1, "docs.rs"), s, lists)).toEqual({ kind: "ask" });
  });

  it("groups repeats by agent and host, newest first; lists requests newest first", () => {
    const s = {
      ...state(),
      networkBlocked: {
        "3": row(3, "a.example.com"),
        "5": row(5, "A.example.com."),
        "9": row(9, "b.example.com"),
      },
    };
    expect(blockedLog(s).map((g) => [g.host, g.latest.id, g.count])).toEqual([
      ["b.example.com", 9, 1],
      ["a.example.com", 5, 2],
    ]);
    expect(requestHistory(s).map((r) => r.id)).toEqual(["r2", "r1"]);
  });

  it("counts a one-hour grant as gone once it ends, before the sweeper revokes it", () => {
    const s = {
      ...state(),
      grants: {
        g1: {
          id: "g1",
          kind: "domain",
          value: "a.org",
          scope: "project",
          status: "active",
          grantedAt: "2026-12-05T08:00:00Z",
        },
        g2: {
          id: "g2",
          kind: "domain",
          value: "b.org",
          scope: "hour",
          agentId: "kabir",
          status: "active",
          expiresAt: "2026-12-05T09:00:00Z",
          grantedAt: "2026-12-05T08:00:00Z",
        },
        g3: {
          id: "g3",
          kind: "domain",
          value: "c.org",
          scope: "agent",
          agentId: "kabir",
          status: "revoked",
          grantedAt: "2026-12-05T08:00:00Z",
        },
      },
    } as unknown as ProjectState;
    expect(
      activeGrants(s, new Date("2026-12-05T08:30:00Z"))
        .map((g) => g.id)
        .sort(),
    ).toEqual(["g1", "g2"]);
    expect(activeGrants(s, new Date("2026-12-05T09:30:00Z")).map((g) => g.id)).toEqual(["g1"]);
  });
});
