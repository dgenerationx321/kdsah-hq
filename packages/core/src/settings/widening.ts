import type { NetworkPreset, ProjectSettings } from "@kdsah-hq/shared";

const PRESET_ORDER: readonly NetworkPreset[] = ["strict", "balanced", "open"];

/** A number limit where undefined means "no limit": raising or removing it widens. */
const raisedCap = (from: number | undefined, to: number | undefined): boolean =>
  from !== undefined && (to === undefined || to > from);

/**
 * The changes from `from` to `to` that give HQ more power or more spend (OQ-28, ADR 0043), each in plain
 * words. Such a change needs the user's passkey; an empty list means the change only narrows (or keeps)
 * what HQ may do, which applies at once.
 */
export const wideningChanges = (from: ProjectSettings, to: ProjectSettings): string[] => {
  const out: string[] = [];
  if (from.mode === "copilot" && to.mode === "autopilot") out.push("Autopilot turned on");
  const a = from.limits;
  const b = to.limits;
  if (b.maxParallel > a.maxParallel) out.push("more agents may work in parallel");
  if (b.maxGateRounds > a.maxGateRounds) out.push("more gate rounds before an escalation");
  if (raisedCap(a.dailyBudgetUsd, b.dailyBudgetUsd)) out.push("the daily budget raised or removed");
  if (raisedCap(a.projectBudgetUsd, b.projectBudgetUsd)) {
    out.push("the project budget raised or removed");
  }
  // Autopilot approves team changes up to maxAgents; unset means it approves none (ADR 0025).
  if (b.maxAgents !== undefined && (a.maxAgents === undefined || b.maxAgents > a.maxAgents)) {
    out.push("Autopilot may approve larger teams");
  }
  const roles = b.allowedOnDemandRoles.filter((r) => !a.allowedOnDemandRoles.includes(r));
  if (roles.length > 0) out.push(`Autopilot may add the roles ${roles.join(", ")}`);
  if (PRESET_ORDER.indexOf(to.network.preset) > PRESET_ORDER.indexOf(from.network.preset)) {
    out.push(`the network preset opened to ${to.network.preset}`);
  }
  const domains = to.network.project.filter((d) => !from.network.project.includes(d));
  if (domains.length > 0) {
    const shown = domains.slice(0, 5).join(", ");
    out.push(`new allowed websites: ${shown}${domains.length > 5 ? " …" : ""}`);
  }
  return out;
};
