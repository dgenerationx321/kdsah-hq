import { HqError, type StackDomainDecision, type StackView } from "@kdsah-hq/shared";
import type { ApprovalBinding } from "../approvals/approval-service.js";
import { payloadHash } from "../approvals/binding.js";
import type { ProjectRegistry } from "../projects/registry.js";
import type { SkillContext } from "../skills/context.js";
import { readProjectRegistry } from "../skills/project.js";

export interface StackService {
  /** The detected stacks and each domain's status. */
  view(projectId: string): StackView;
  /** The detected domains the user allowed: the stack layer of every agent's allowlist (§1.7). */
  allowed(projectId: string): string[];
  /**
   * Checks the decisions name detected domains of their stacks (nothing else can be allowed this way),
   * and says whether any widens access (allows a domain not allowed now).
   */
  check(projectId: string, decisions: readonly StackDomainDecision[]): { widens: boolean };
  /** The passkey binding of exactly these decisions. */
  binding(projectId: string, decisions: readonly StackDomainDecision[]): ApprovalBinding;
}

/**
 * Detected stack domains and the user's decisions on them (§1.7 "confirmed at setup", OQ-20,
 * ADR 0065). Detection is the skills context's (§1.10, ADR 0028), read from the project's checkout;
 * decisions are events. A domain is in an allowlist only while it is both detected and allowed, so a
 * dependency removed from the project takes its domains with it.
 */
export const createStackService = (deps: {
  registry: ProjectRegistry;
  skills: Pick<SkillContext, "stacksOf">;
  /** The stack ids the project's own registry defines (tests inject a fake). */
  projectEntries?: (repoRoot: string) => ReadonlySet<string>;
}): StackService => {
  const { registry, skills } = deps;
  const projectEntries =
    deps.projectEntries ??
    ((repoRoot: string) => new Set(readProjectRegistry(repoRoot).value.map((e) => e.id)));

  const detected = (projectId: string) =>
    skills.stacksOf(registry.get(projectId).repoRoot).stacks.map((s) => ({
      id: s.id,
      label: s.label,
      domains: [...new Set(s.domains.map((d) => d.toLowerCase()))],
    }));

  const decided = (projectId: string) => registry.runtime(projectId).engine.state("stackDomains");

  /**
   * A domain's status for the stack that detects it now: a decision made for another stack (one since
   * removed, or replaced by a project entry naming the same domain) counts as no decision — asked again.
   */
  const statusOf = (
    rows: ReturnType<typeof decided>,
    domain: string,
    stackId: string,
  ): "pending" | "allowed" | "denied" => {
    const row = rows[domain];
    return row?.stackId === stackId ? row.status : "pending";
  };

  return {
    view(projectId) {
      const own = projectEntries(registry.get(projectId).repoRoot);
      const stacks: StackView["stacks"] = detected(projectId).map((s) =>
        own.has(s.id)
          ? { ...s, source: "project", file: `.kdsah-hq/registry/${s.id}.yaml` }
          : { ...s, source: "shipped" },
      );
      const rows = decided(projectId);
      const domains: StackView["domains"] = [];
      const seen = new Set<string>();
      for (const stack of stacks) {
        for (const domain of stack.domains) {
          if (seen.has(domain)) continue;
          seen.add(domain);
          domains.push({ domain, stackId: stack.id, status: statusOf(rows, domain, stack.id) });
        }
      }
      return { stacks, domains };
    },

    allowed(projectId) {
      const rows = decided(projectId);
      const out = new Set<string>();
      for (const stack of detected(projectId)) {
        for (const domain of stack.domains) {
          if (statusOf(rows, domain, stack.id) === "allowed") out.add(domain);
        }
      }
      return [...out];
    },

    check(projectId, decisions) {
      const stacks = new Map(detected(projectId).map((s) => [s.id, new Set(s.domains)]));
      const rows = decided(projectId);
      const domains = new Set<string>();
      let widens = false;
      for (const d of decisions) {
        const domain = d.domain.toLowerCase();
        if (stacks.get(d.stackId)?.has(domain) !== true) {
          throw new HqError(
            "VALIDATION_FAILED",
            `${domain} is not a domain of the detected stack ${d.stackId}`,
            { fix: "Only the domains shown for a detected stack can be decided here." },
          );
        }
        if (domains.has(domain)) {
          throw new HqError("VALIDATION_FAILED", `${domain} is decided twice`);
        }
        domains.add(domain);
        if (d.decision === "allow" && statusOf(rows, domain, d.stackId) !== "allowed")
          widens = true;
      }
      return { widens };
    },

    binding(projectId, decisions) {
      const sorted = [...decisions]
        .map((d) => ({ ...d, domain: d.domain.toLowerCase() }))
        .sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0));
      return { kind: "stack-domains", projectId, decisionsHash: payloadHash(sorted) };
    },
  };
};
