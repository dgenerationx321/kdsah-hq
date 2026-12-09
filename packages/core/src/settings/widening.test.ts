import { describe, expect, it } from "vitest";
import type { ProjectSettings } from "@kdsah-hq/shared";
import { settingsProjection } from "../projections/settings.js";
import { wideningChanges } from "./widening.js";

/** OQ-28, ADR 0043: which settings changes need the user's passkey. */

const BASE: ProjectSettings = {
  mode: "copilot",
  limits: {
    maxParallel: 3,
    maxGateRounds: 3,
    dailyBudgetUsd: 10,
    projectBudgetUsd: 100,
    maxAgents: 4,
    allowedOnDemandRoles: ["qa"],
  },
  network: { preset: "balanced", project: ["docs.example.com"] },
};
const change = (over: {
  mode?: ProjectSettings["mode"];
  limits?: Partial<ProjectSettings["limits"]>;
  network?: Partial<ProjectSettings["network"]>;
}): ProjectSettings => ({
  mode: over.mode ?? BASE.mode,
  limits: { ...BASE.limits, ...over.limits },
  network: { ...BASE.network, ...over.network },
});

describe("wideningChanges", () => {
  it.each<[string, ProjectSettings]>([
    ["Autopilot turned on", change({ mode: "autopilot" })],
    ["more agents may work in parallel", change({ limits: { maxParallel: 4 } })],
    ["more gate rounds before an escalation", change({ limits: { maxGateRounds: 5 } })],
    ["the daily budget raised or removed", change({ limits: { dailyBudgetUsd: 20 } })],
    ["the daily budget raised or removed", change({ limits: { dailyBudgetUsd: undefined } })],
    ["the project budget raised or removed", change({ limits: { projectBudgetUsd: 200 } })],
    ["Autopilot may approve larger teams", change({ limits: { maxAgents: 6 } })],
    [
      "Autopilot may merge pull requests that pass every gate",
      change({ limits: { autoMerge: true } }),
    ],
    [
      "Autopilot may add the roles security-engineer",
      change({ limits: { allowedOnDemandRoles: ["qa", "security-engineer"] } }),
    ],
    ["the network preset opened to open", change({ network: { preset: "open" } })],
    [
      "new allowed websites: api.example.com",
      change({ network: { project: ["docs.example.com", "api.example.com"] } }),
    ],
  ])("widens: %s", (reason, to) => {
    expect(wideningChanges(BASE, to)).toEqual([reason]);
  });

  it("an unset Autopilot team limit that becomes set widens; unset never was a cap", () => {
    const from = change({ limits: { maxAgents: undefined } });
    expect(wideningChanges(from, change({ limits: { maxAgents: 2 } }))).toEqual([
      "Autopilot may approve larger teams",
    ]);
    expect(wideningChanges(BASE, change({ limits: { maxAgents: undefined } }))).toEqual([]);
  });

  it("turning Autopilot merge off narrows (OQ-37, ADR 0086)", () => {
    const on = change({ limits: { autoMerge: true } });
    expect(wideningChanges(on, BASE)).toEqual([]);
    expect(wideningChanges(on, change({ limits: { autoMerge: false } }))).toEqual([]);
  });

  it("a budget that was unlimited stays a narrowing change when one is set", () => {
    const from = change({ limits: { dailyBudgetUsd: undefined } });
    expect(wideningChanges(from, change({ limits: { dailyBudgetUsd: 5 } }))).toEqual([]);
  });

  it("narrowing or keeping everything needs no passkey", () => {
    expect(wideningChanges(BASE, BASE)).toEqual([]);
    const narrower = change({
      limits: {
        maxParallel: 1,
        maxGateRounds: 2,
        dailyBudgetUsd: 5,
        maxAgents: 2,
        allowedOnDemandRoles: [],
      },
      network: { preset: "strict", project: [] },
    });
    expect(wideningChanges(BASE, narrower)).toEqual([]);
    expect(wideningChanges(change({ mode: "autopilot" }), BASE)).toEqual([]);
  });

  it("lists every widening change of one edit, websites capped at five", () => {
    const many = Array.from({ length: 7 }, (_, i) => `d${String(i)}.example.com`);
    const out = wideningChanges(BASE, change({ mode: "autopilot", network: { project: many } }));
    expect(out).toEqual([
      "Autopilot turned on",
      "new allowed websites: d0.example.com, d1.example.com, d2.example.com, d3.example.com, d4.example.com …",
    ]);
  });
});

describe("settings projection", () => {
  const at = "2026-12-03T10:00:00.000Z";
  const meta = { id: 1, at, actor: "hq" as const };
  it("keeps the last settings and the files' hash last taken", () => {
    let state = settingsProjection.apply(
      {},
      {
        ...meta,
        type: "settings.changed",
        settings: BASE,
        source: "file",
        fileHash: "a".repeat(64),
      },
    );
    state = settingsProjection.apply(state, {
      ...meta,
      id: 2,
      type: "settings.changed",
      settings: change({ limits: { maxParallel: 1 } }),
      source: "user",
    });
    expect(state.current).toEqual({
      settings: change({ limits: { maxParallel: 1 } }),
      source: "user",
      fileHash: "a".repeat(64),
      changedAt: at,
    });
  });
});
