import { describe, expect, it } from "vitest";
import { wideningReasons } from "@kdsah-hq/core";
import { DEFAULT_NOTIFICATIONS, type ProjectSettings } from "@kdsah-hq/shared";
import { en } from "../../i18n/en.js";
import { hi } from "../../i18n/hi.js";
import {
  fromDraft,
  fromNotifyDraft,
  toDraft,
  toNotifyDraft,
  wideningText,
  type Draft,
} from "./model.js";

/** The Settings form's pure parts (P3-09 part B). */

const BASE: ProjectSettings = {
  mode: "copilot",
  limits: { maxParallel: 3, maxGateRounds: 3, dailyBudgetUsd: 10, allowedOnDemandRoles: ["qa"] },
  network: { preset: "balanced", project: ["docs.example.com"] },
};

const draft = (over: Partial<Draft>): Draft => ({ ...toDraft(BASE), ...over });

describe("project settings form", () => {
  it("round-trips the settings through the form", () => {
    expect(fromDraft(toDraft(BASE))).toEqual({ settings: BASE });
  });

  it("reads empty optional fields as no limit, and tidies lists", () => {
    const got = fromDraft(
      draft({
        dailyBudgetUsd: "",
        projectBudgetUsd: " 7.50 ",
        maxAgents: "4",
        roles: "QA, security-engineer  qa",
        domains: "docs.example.com\n\n API.example.com \ndocs.example.com",
      }),
    );
    expect(got.errors).toBeUndefined();
    expect(got).toEqual({
      settings: {
        mode: "copilot",
        limits: {
          maxParallel: 3,
          maxGateRounds: 3,
          projectBudgetUsd: 7.5,
          maxAgents: 4,
          allowedOnDemandRoles: ["qa", "security-engineer"],
        },
        network: { preset: "balanced", project: ["docs.example.com", "api.example.com"] },
      },
    });
  });

  it("names each field to fix", () => {
    const got = fromDraft(
      draft({
        maxParallel: "0",
        maxGateRounds: "2.5",
        dailyBudgetUsd: "-1",
        maxAgents: "many",
        roles: "Bad Role!",
        domains: "https://docs.example.com/path",
      }),
    );
    expect(got.errors).toEqual({
      maxParallel: "settings.error.whole",
      maxGateRounds: "settings.error.whole",
      dailyBudgetUsd: "settings.error.money",
      maxAgents: "settings.error.whole",
      roles: "settings.error.role",
      domains: "settings.error.domain",
    });
  });

  it("takes plain digits only: no hex, exponents, signs or unsafe integers", () => {
    for (const bad of ["0x10", "1e3", "+3", "99999999999999999999", "3.0"]) {
      expect(fromDraft(draft({ maxParallel: bad })).errors?.maxParallel, bad).toBe(
        "settings.error.whole",
      );
    }
    for (const bad of ["0x10", "1e3", "+3", ".5", "5."]) {
      expect(fromDraft(draft({ dailyBudgetUsd: bad })).errors?.dailyBudgetUsd, bad).toBe(
        "settings.error.money",
      );
    }
    expect(fromDraft(draft({ dailyBudgetUsd: "0.25" })).errors).toBeUndefined();
  });

  it("words every widening reason in both languages, with its values", () => {
    const wider: ProjectSettings = {
      mode: "autopilot",
      limits: {
        maxParallel: 5,
        maxGateRounds: 4,
        maxAgents: 6,
        allowedOnDemandRoles: ["qa", "pm"],
      },
      network: { preset: "open", project: ["docs.example.com", "api.example.com"] },
    };
    const reasons = wideningReasons(BASE, wider);
    expect(reasons.map((r) => r.kind)).toEqual([
      "autopilot",
      "maxParallel",
      "maxGateRounds",
      "dailyBudget",
      "maxAgents",
      "roles",
      "preset",
      "domains",
    ]);
    for (const dict of [en, hi]) {
      for (const r of reasons) {
        const { key, vars, labels } = wideningText(r);
        const named = Object.fromEntries(
          Object.entries(labels ?? {}).map(([k, label]) => [k, dict[label]]),
        );
        const text = Object.entries({ ...vars, ...named }).reduce(
          (s, [k, v]) => s.replace(`{${k}}`, v),
          dict[key],
        );
        expect(text).not.toMatch(/\{\w+\}/u);
      }
    }
    const many = ["a1.example.com", "a2.example.com", "a3.example.com", "a4.example.com"];
    expect(
      wideningText({ kind: "domains", domains: [...many, "a5.example.com", "a6.example.com"] })
        .vars,
    ).toEqual({ domains: `${many.join(", ")}, a5.example.com …` });
    expect(wideningText({ kind: "preset", preset: "open" }).labels).toEqual({
      preset: "settings.preset.open",
    });
  });
});

describe("notifications form", () => {
  it("saves events alone, or with quiet hours that may cross midnight", () => {
    const d = toNotifyDraft(DEFAULT_NOTIFICATIONS);
    expect(fromNotifyDraft(d)).toEqual({ settings: DEFAULT_NOTIFICATIONS });
    expect(fromNotifyDraft({ ...d, quiet: true, from: "22:30", to: "06:45" })).toEqual({
      settings: { ...DEFAULT_NOTIFICATIONS, quietHours: { from: "22:30", to: "06:45" } },
    });
  });

  it("refuses times that are missing or equal", () => {
    const d = { ...toNotifyDraft(DEFAULT_NOTIFICATIONS), quiet: true };
    expect(fromNotifyDraft({ ...d, from: "", to: "07:00" })).toEqual({
      error: "settings.error.clock",
      field: "from",
    });
    expect(fromNotifyDraft({ ...d, from: "06:00", to: "7" })).toEqual({
      error: "settings.error.clock",
      field: "to",
    });
    expect(fromNotifyDraft({ ...d, from: "07:00", to: "07:00" })).toEqual({
      error: "settings.error.sameClock",
      field: "to",
    });
  });
});
