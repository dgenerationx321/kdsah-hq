import type { NetworkPreset, ProjectSettings } from "@kdsah-hq/shared";

const PRESET_ORDER: readonly NetworkPreset[] = ["strict", "balanced", "open"];

/** A number limit where undefined means "no limit": raising or removing it widens. */
const raisedCap = (from: number | undefined, to: number | undefined): boolean =>
  from !== undefined && (to === undefined || to > from);

/** One way a settings change gives HQ more power or more spend (OQ-28, ADR 0043). */
export type Widening =
  | { kind: "autopilot" }
  | { kind: "maxParallel" }
  | { kind: "maxGateRounds" }
  | { kind: "dailyBudget" }
  | { kind: "projectBudget" }
  | { kind: "maxAgents" }
  | { kind: "autoMerge" }
  | { kind: "roles"; roles: string[] }
  | { kind: "preset"; preset: NetworkPreset }
  | { kind: "domains"; domains: string[] };

/**
 * The changes from `from` to `to` that give HQ more power or more spend, as data (the UI words them in
 * the reader's language). An empty list means the change only narrows (or keeps) what HQ may do.
 */
export const wideningReasons = (from: ProjectSettings, to: ProjectSettings): Widening[] => {
  const out: Widening[] = [];
  if (from.mode === "copilot" && to.mode === "autopilot") out.push({ kind: "autopilot" });
  const a = from.limits;
  const b = to.limits;
  if (b.maxParallel > a.maxParallel) out.push({ kind: "maxParallel" });
  if (b.maxGateRounds > a.maxGateRounds) out.push({ kind: "maxGateRounds" });
  if (raisedCap(a.dailyBudgetUsd, b.dailyBudgetUsd)) out.push({ kind: "dailyBudget" });
  if (raisedCap(a.projectBudgetUsd, b.projectBudgetUsd)) out.push({ kind: "projectBudget" });
  // Autopilot approves team changes up to maxAgents; unset means it approves none (ADR 0025).
  if (b.maxAgents !== undefined && (a.maxAgents === undefined || b.maxAgents > a.maxAgents)) {
    out.push({ kind: "maxAgents" });
  }
  // Autopilot merging PRs by itself (OQ-37, ADR 0086).
  if (b.autoMerge === true && a.autoMerge !== true) out.push({ kind: "autoMerge" });
  const roles = b.allowedOnDemandRoles.filter((r) => !a.allowedOnDemandRoles.includes(r));
  if (roles.length > 0) out.push({ kind: "roles", roles });
  if (PRESET_ORDER.indexOf(to.network.preset) > PRESET_ORDER.indexOf(from.network.preset)) {
    out.push({ kind: "preset", preset: to.network.preset });
  }
  const domains = to.network.project.filter((d) => !from.network.project.includes(d));
  if (domains.length > 0) out.push({ kind: "domains", domains });
  return out;
};

const describe = (w: Widening): string => {
  switch (w.kind) {
    case "autopilot":
      return "Autopilot turned on";
    case "maxParallel":
      return "more agents may work in parallel";
    case "maxGateRounds":
      return "more gate rounds before an escalation";
    case "dailyBudget":
      return "the daily budget raised or removed";
    case "projectBudget":
      return "the project budget raised or removed";
    case "maxAgents":
      return "Autopilot may approve larger teams";
    case "autoMerge":
      return "Autopilot may merge pull requests that pass every gate";
    case "roles":
      return `Autopilot may add the roles ${w.roles.join(", ")}`;
    case "preset":
      return `the network preset opened to ${w.preset}`;
    case "domains":
      return `new allowed websites: ${w.domains.slice(0, 5).join(", ")}${w.domains.length > 5 ? " …" : ""}`;
  }
};

/**
 * The changes from `from` to `to` that give HQ more power or more spend (OQ-28, ADR 0043), each in plain
 * words. Such a change needs the user's passkey; an empty list means the change only narrows (or keeps)
 * what HQ may do, which applies at once.
 */
export const wideningChanges = (from: ProjectSettings, to: ProjectSettings): string[] =>
  wideningReasons(from, to).map(describe);
