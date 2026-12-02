import { describe, expect, it } from "vitest";
import {
  AgentIdSchema,
  NetworkYamlSchema,
  type GrantRow,
  type NetworkYaml,
} from "@kdsah-hq/shared";
import { allowedDomains, effectiveAllowlist, expiredGrants, isExfilRisk } from "./allowlist.js";

const ravi = AgentIdSchema.parse("ravi");
const network = (over: Partial<NetworkYaml> = {}): NetworkYaml =>
  NetworkYamlSchema.parse({
    project: ["docs.mycompany.com"],
    roles: { "security-engineer": ["osv.dev"], "backend-dev": ["pkg.go.dev"] },
    agents: { ravi: ["api.razorpay.com"], meera: ["only.meera.com"] },
    ...over,
  });

const grant = (over: Partial<GrantRow>): GrantRow => ({
  id: "g1",
  kind: "domain",
  value: "api.stripe.com",
  scope: "agent",
  agentId: ravi,
  status: "active",
  grantedAt: "2026-12-02T10:00:00.000Z",
  ...over,
});

const NOW = "2026-12-02T11:00:00.000Z";
const base = ["anthropic.com", "github.com", "registry.npmjs.org"];

const list = (over: Partial<Parameters<typeof effectiveAllowlist>[0]> = {}) =>
  effectiveAllowlist({
    agentId: ravi,
    role: "backend-dev",
    base,
    stackDomains: ["nextjs.org"],
    roleDomains: ["owasp.org"],
    network: network(),
    grants: {},
    now: NOW,
    ...over,
  });

describe("effective allowlist (§1.7)", () => {
  it("merges every layer for the agent, with the layer each entry came from", () => {
    const result = list({ grants: { g1: grant({}) } });
    expect(result.open).toBe(false);
    expect(Object.fromEntries(result.entries.map((e) => [e.domain, e.layer]))).toEqual({
      "anthropic.com": "base",
      "github.com": "base",
      "registry.npmjs.org": "base",
      "nextjs.org": "stack",
      "owasp.org": "role",
      "docs.mycompany.com": "project",
      "pkg.go.dev": "project",
      "api.razorpay.com": "project",
      "api.stripe.com": "grant",
    });
  });

  it("keeps the most specific layer when a domain is listed twice", () => {
    const result = list({ network: network({ project: ["github.com"] }) });
    expect(result.entries.find((e) => e.domain === "github.com")?.layer).toBe("project");
  });

  it("counts only this agent's grants, project-wide grants, and grants that have not ended", () => {
    const result = list({
      grants: {
        mine: grant({ id: "mine", value: "a.example.com" }),
        theirs: grant({
          id: "theirs",
          value: "b.example.com",
          agentId: AgentIdSchema.parse("meera"),
        }),
        everyone: {
          id: "everyone",
          kind: "domain",
          value: "c.example.com",
          scope: "project",
          status: "active",
          grantedAt: "2026-12-02T10:00:00.000Z",
        },
        hour: grant({
          id: "hour",
          value: "d.example.com",
          scope: "hour",
          expiresAt: "2026-12-02T11:30:00.000Z",
        }),
        over: grant({ id: "over", value: "e.example.com", scope: "hour", expiresAt: NOW }),
        revoked: grant({ id: "revoked", value: "f.example.com", status: "revoked" }),
        secret: grant({ id: "secret", kind: "secret", value: "STRIPE_KEY" }),
      },
    });
    const grants = result.entries.filter((e) => e.layer === "grant");
    expect(grants).toEqual([
      { domain: "a.example.com", layer: "grant" },
      { domain: "c.example.com", layer: "grant" },
      { domain: "d.example.com", layer: "grant", expiresAt: "2026-12-02T11:30:00.000Z" },
    ]);
  });

  it("strict leaves out the stack and role layers; open allows everything", () => {
    const strict = list({ network: network({ preset: "strict" }) });
    expect(strict.entries.some((e) => e.layer === "stack" || e.layer === "role")).toBe(false);
    expect(strict.entries.some((e) => e.layer === "project")).toBe(true);
    const open = list({ network: network({ preset: "open" }) });
    expect(open.open).toBe(true);
    expect(allowedDomains(open)).toEqual(["*"]);
    expect(allowedDomains(strict)).toContain("anthropic.com");
  });

  it("finds the grants the expiry sweeper must revoke", () => {
    const grants = {
      a: grant({ id: "a", scope: "hour", expiresAt: "2026-12-02T10:59:00.000Z" }),
      b: grant({ id: "b", scope: "hour", expiresAt: "2026-12-02T12:00:00.000Z" }),
      c: grant({ id: "c" }),
      d: grant({
        id: "d",
        scope: "hour",
        expiresAt: "2026-12-02T10:00:00.000Z",
        status: "revoked",
      }),
    };
    expect(expiredGrants(grants, NOW).map((g) => g.id)).toEqual(["a"]);
  });
});

describe("data-exfiltration warnings", () => {
  it("flags paste sites, file sharing and generic webhooks, including subdomains", () => {
    for (const d of ["pastebin.com", "webhook.site", "abc.ngrok-free.app", "hooks.slack.com"]) {
      expect(isExfilRisk(d)).toBe(true);
    }
    for (const d of ["docs.stripe.com", "github.com", "notpastebin.com"]) {
      expect(isExfilRisk(d)).toBe(false);
    }
  });
});
