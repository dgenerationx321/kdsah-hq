import { describe, expect, it } from "vitest";
import type { SetupReport, SetupStateView, StackView } from "@kdsah-hq/shared";
import { allRequiredDone, blockedBy, firstOpen, isDone, nextStep, STEPS } from "./model.js";

/** The wizard's ticks come from real state only (§1.17, ADR 0064). */

const report = (ok: boolean): SetupReport => ({
  machine: { os: "linux", release: "6", ramGb: 16, cpus: 8, suggestedMaxAgents: 6 },
  checks: [],
  ok,
});

const state = (over: Partial<SetupStateView> = {}): SetupStateView => ({
  firstRun: true,
  sandboxMode: null,
  projects: 0,
  aiAccounts: 0,
  repoAccounts: 0,
  passkey: false,
  telegram: { connected: false, paired: false },
  ...over,
});

const project = {
  id: "shop-7f3a2c",
  name: "shop",
  inputs: 0,
  runsAgents: true,
  gitToken: true,
};
const noStack: StackView = { stacks: [], domains: [] };

describe("setup wizard model", () => {
  it("opens at the first step not done, skipping the optional one", () => {
    expect(firstOpen({})).toBe("machine");
    expect(firstOpen({ report: report(false), state: state() })).toBe("prerequisites");
    expect(firstOpen({ report: report(true), state: state({ sandboxMode: "lite" }) })).toBe("repo");
    const allButPrd = {
      report: report(true),
      state: state({ sandboxMode: "sbx", project, aiAccounts: 1, passkey: true }),
      stack: noStack,
    };
    // Telegram is optional: the wizard goes on to the PRD.
    expect(firstOpen(allButPrd)).toBe("prd");
    expect(allRequiredDone(allButPrd)).toBe(true);
  });

  it("each tick reads its own fact", () => {
    const facts = {
      report: report(true),
      state: state({
        telegram: { connected: true, paired: true },
        project: { ...project, inputs: 1 },
      }),
      stack: {
        stacks: [],
        domains: [{ domain: "nextjs.org", stackId: "nextjs", status: "pending" as const }],
      },
    };
    expect(isDone("telegram", facts)).toBe(true);
    expect(isDone("prd", facts)).toBe(true);
    expect(isDone("stack", facts)).toBe(false);
    expect(isDone("passkey", facts)).toBe(false);
    expect(allRequiredDone(facts)).toBe(false);
  });

  it("a repository on GitHub or GitLab is not connected until a token for it is (ADR 0070)", () => {
    const noToken = state({ project: { ...project, gitToken: false } });
    expect(isDone("repo", { state: noToken })).toBe(false);
    expect(blockedBy("prd", { state: noToken })).toBe("repo");
    expect(isDone("repo", { state: state({ project }) })).toBe(true);
  });

  it("the stack and PRD steps need a project; the stack step also needs the passkey", () => {
    expect(blockedBy("stack", { state: state() })).toBe("repo");
    expect(blockedBy("prd", { state: state() })).toBe("repo");
    expect(blockedBy("stack", { state: state({ project }) })).toBe("passkey");
    expect(blockedBy("stack", { state: state({ project, passkey: true }) })).toBeUndefined();
    expect(blockedBy("telegram", {})).toBeUndefined();
    // The test run needs a project, a sandbox choice and a passkey (agents start only after one).
    expect(blockedBy("testrun", { state: state({ project }) })).toBe("sandbox");
    expect(blockedBy("testrun", { state: state({ project, sandboxMode: "lite" }) })).toBe(
      "accounts",
    );
    expect(
      blockedBy("testrun", { state: state({ project, sandboxMode: "lite", aiAccounts: 1 }) }),
    ).toBe("passkey");
  });

  it("steps run in §1.17 order, the PRD last", () => {
    expect(STEPS[0]).toBe("machine");
    expect(STEPS.at(-1)).toBe("prd");
    expect(nextStep("passkey")).toBe("stack");
    expect(nextStep("testrun")).toBe("prd");
    expect(nextStep("prd")).toBeUndefined();
  });
});
